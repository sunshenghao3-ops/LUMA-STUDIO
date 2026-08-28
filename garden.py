#!/usr/bin/env python3
"""garden — VAST Garden 平台命令行工具(纯标准库,零依赖)。

用法: garden <命令> [参数]
命令:
  login                 浏览器一键授权登录(设备码流程,零复制)
  logout                清除本地凭证
  whoami                显示当前登录用户
  deploy                打包当前目录并部署(自动记住项目)
  list                  我的项目列表
  status [slug]         项目状态
  logs [slug] [--deploy]查看运行日志(--deploy 看最近一次部署日志)
  restart [slug]        重启后端服务
  rollback [slug] [ver] 版本列表 / 回滚到指定版本
  env list|set|unset    环境变量管理(set KEY=VALUE ...)
  open [slug]           打印并打开访问地址
  agentmd               输出给 AI 编程助手的部署说明(AGENTS.md)
"""

import argparse
import json
import os
import socket
import sys
import time
import urllib.error
import urllib.request
import webbrowser
import zipfile
from pathlib import Path

try:  # 管道/agent 场景下保证输出实时可见
    sys.stdout.reconfigure(line_buffering=True)
except Exception:
    pass

SERVER = os.environ.get("GARDEN_SERVER", "https://garden.tripolabs.com").rstrip("/")
CONFIG_DIR = Path.home() / ".config" / "garden"
CONFIG_FILE = CONFIG_DIR / "config.json"
PROJECT_FILE = Path(".garden") / "project.json"

EXCLUDE_DIRS = {
    ".git", "node_modules", "__pycache__", ".venv", "venv", ".garden",
    ".idea", ".vscode", ".mypy_cache", ".pytest_cache", ".turbo",
}
EXCLUDE_FILE_PREFIXES = (".env",)
EXCLUDE_FILE_NAMES = {".DS_Store"}
MAX_ATTEMPTS = 3


# ---------- 基础设施 ----------


def load_config() -> dict:
    try:
        return json.loads(CONFIG_FILE.read_text())
    except Exception:
        return {}


def save_config(cfg: dict) -> None:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2))
    os.chmod(CONFIG_FILE, 0o600)


def get_token() -> str:
    return os.environ.get("GARDEN_TOKEN") or load_config().get("token", "")


def request(method: str, path: str, body: dict | None = None, raw: bytes | None = None,
            content_type: str = "application/json", auth: bool = True):
    url = SERVER + path
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(url, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", content_type)
    if auth:
        token = get_token()
        if not token:
            die("未登录,先运行: garden login (或设置 GARDEN_TOKEN 环境变量)")
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            text = resp.read().decode("utf-8", "replace")
            ctype = resp.headers.get("content-type", "")
            return json.loads(text) if "json" in ctype else text
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        try:
            detail = json.loads(detail).get("detail", detail)
        except Exception:
            pass
        if e.code == 401:
            die("认证失败(token 无效或已吊销),请重新 garden login")
        die(f"请求失败 [{e.code}]: {detail}")
    except urllib.error.URLError as e:
        die(f"无法连接 {SERVER}: {e.reason}")


def die(msg: str, code: int = 1):
    print(f"✗ {msg}", file=sys.stderr)
    sys.exit(code)


def load_project() -> dict:
    try:
        return json.loads(PROJECT_FILE.read_text())
    except Exception:
        return {}


def save_project(data: dict) -> None:
    PROJECT_FILE.parent.mkdir(exist_ok=True)
    PROJECT_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2))


def resolve_slug(arg_slug: str | None) -> str:
    slug = arg_slug or load_project().get("slug", "")
    if not slug:
        die("未指定项目:传入 slug 参数,或先在项目目录里 garden deploy 一次")
    return slug


# ---------- 登录 ----------


def cmd_login(_args):
    resp = request("POST", "/api/auth/device/start",
                   {"hostname": socket.gethostname()}, auth=False)
    url = resp["verification_url"]
    print("正在打开浏览器授权…")
    print(f"  若未自动打开,请访问: {url}")
    try:
        webbrowser.open(url)
    except Exception:
        pass
    deadline = time.time() + resp.get("expires_in", 600)
    interval = max(resp.get("interval", 2), 1)
    while time.time() < deadline:
        time.sleep(interval)
        r = request("POST", "/api/auth/device/poll",
                    {"device_code": resp["device_code"]}, auth=False)
        st = r.get("status")
        if st == "ok":
            cfg = load_config()
            cfg["token"] = r["token"]
            save_config(cfg)
            print(f"✓ 已登录为 {r.get('name', '')}")
            return
        if st == "expired":
            die("授权已过期,请重新运行 garden login")
    die("等待授权超时")


def cmd_logout(_args):
    cfg = load_config()
    cfg.pop("token", None)
    save_config(cfg)
    print("✓ 已退出(如需彻底作废,可在网页「API Token」里吊销)")


def cmd_whoami(_args):
    me = request("GET", "/api/auth/me")
    print(f"{me['name']} ({me.get('email') or '无邮箱'}) role={me['role']}")


# ---------- 打包与部署 ----------


def make_zip() -> bytes:
    import io

    buf = io.BytesIO()
    count = 0
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for root, dirs, files in os.walk("."):
            dirs[:] = [d for d in dirs if d not in EXCLUDE_DIRS]
            for name in files:
                if name in EXCLUDE_FILE_NAMES or name.startswith(EXCLUDE_FILE_PREFIXES):
                    continue
                if name.endswith(".zip"):
                    continue
                p = Path(root) / name
                zf.write(p, p.relative_to("."))
                count += 1
    data = buf.getvalue()
    size_mb = len(data) / 1024 / 1024
    print(f"打包完成: {count} 个文件, {size_mb:.1f} MB (已排除 .git/node_modules/.env*)")
    if size_mb > 190:
        die("包超过 190MB,请检查是否包含产物/大文件")
    return data


def multipart_body(fields: dict, filename: str, file_bytes: bytes) -> tuple[bytes, str]:
    boundary = "----garden" + os.urandom(8).hex()
    parts = []
    for k, v in fields.items():
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode()
        )
    parts.append(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; "
        f"filename=\"{filename}\"\r\nContent-Type: application/zip\r\n\r\n".encode()
    )
    body = b"".join(parts) + file_bytes + f"\r\n--{boundary}--\r\n".encode()
    return body, boundary


def poll_deployment(dep_id: int) -> bool:
    print(f"部署中(任务 #{dep_id}),平台 AI 正在自动装依赖/构建/注册路由…")
    last_status = ""
    while True:
        time.sleep(3)
        d = request("GET", f"/api/deployments/{dep_id}")
        st = d["status"]
        if st != last_status:
            print(f"  状态: {st}" + (f" (第 {d['attempts']} 次尝试)" if st == "building" else ""))
            last_status = st
        if st in ("published", "preview"):
            return True
        if st == "failed" and d["attempts"] >= MAX_ATTEMPTS:
            # AI 失败总结在终局后异步生成,稍等拿人话版原因
            if not d.get("error_summary"):
                print("  分析失败原因中…")
                for _ in range(10):
                    time.sleep(4)
                    d = request("GET", f"/api/deployments/{dep_id}")
                    if d.get("error_summary"):
                        break
            print("\nDEPLOY FAILED")
            if d.get("error_summary"):
                print("—— 失败原因(AI 总结)——")
                print(d["error_summary"])
            elif d.get("error"):
                print(f"错误: {d['error']}")
            tail = "\n".join((d.get("log") or "").splitlines()[-40:])
            if tail:
                print("—— 部署日志尾部 ——")
                print(tail)
            print("\n修复代码后重新运行 garden deploy;仅环境问题可运行 garden redeploy 重试")
            return False


def project_exists(slug: str) -> bool:
    req_ = urllib.request.Request(f"{SERVER}/api/projects/{slug}", method="GET")
    token = get_token()
    if token:
        req_.add_header("Authorization", f"Bearer {token}")
    try:
        urllib.request.urlopen(req_, timeout=30)
        return True
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return False
        raise


def cmd_deploy(args):
    proj = load_project()
    slug = args.slug or proj.get("slug", "")
    zip_bytes = make_zip()

    if slug and project_exists(slug):
        body, boundary = multipart_body({}, "upload.zip", zip_bytes)
        r = request("POST", f"/api/projects/{slug}/versions", raw=body,
                    content_type=f"multipart/form-data; boundary={boundary}")
    else:
        title = args.title or Path.cwd().name
        fields = {"title": title, "description": args.desc or "",
                  "tags": args.tags or "", "slug": slug, "env_vars": ""}
        body, boundary = multipart_body(fields, "upload.zip", zip_bytes)
        r = request("POST", "/api/projects", raw=body,
                    content_type=f"multipart/form-data; boundary={boundary}")
        slug = r["slug"]

    save_project({"slug": slug, "last_deployment_id": r["deployment_id"]})
    ok = poll_deployment(r["deployment_id"])
    if ok:
        url = f"{SERVER}/seed/{slug}/"
        print(f"\nDEPLOY OK url={url}")
        print("(已自动发布到广场,可用 garden open 打开)")
    else:
        sys.exit(1)


def cmd_redeploy(args):
    slug = resolve_slug(args.slug)
    r = request("POST", f"/api/projects/{slug}/redeploy")
    proj = load_project()
    proj["last_deployment_id"] = r["deployment_id"]
    if proj.get("slug") == slug:
        save_project(proj)
    if poll_deployment(r["deployment_id"]):
        print(f"\nDEPLOY OK url={SERVER}/seed/{slug}/")
    else:
        sys.exit(1)


# ---------- 查看与运维 ----------


def cmd_list(_args):
    rows = request("GET", "/api/projects/mine")
    if not rows:
        print("还没有项目,进入项目目录运行 garden deploy")
        return
    for p in rows:
        print(f"{p['slug']:<28} {p['status']:<10} {p['runtime'] or '-':<8} "
              f"views={p['views']:<5} {SERVER}/seed/{p['slug']}/")


def cmd_status(args):
    slug = resolve_slug(args.slug)
    p = request("GET", f"/api/projects/{slug}")
    print(f"{p['title']}  [{p['status']}]  runtime={p['runtime'] or '-'}")
    print(f"URL: {SERVER}/seed/{slug}/  views={p['views']}")
    if p.get("backend_url"):
        print(f"自维护后端: {p['backend_url']} (经 /seed/{slug}/api/ 反代)")
    rt = request("GET", f"/api/projects/{slug}/runtime")
    if rt["is_service"]:
        print(f"服务状态: {'运行中' if rt['active'] else '已停止(garden logs 看原因)'}")


def cmd_logs(args):
    slug = resolve_slug(args.slug)
    if args.deploy:
        dep_id = load_project().get("last_deployment_id")
        if not dep_id:
            die("本地没有记录部署任务,请在部署过的项目目录运行")
        d = request("GET", f"/api/deployments/{dep_id}")
        print(d.get("log") or "(无日志)")
        return
    rt = request("GET", f"/api/projects/{slug}/runtime")
    if not rt["is_service"]:
        print("静态项目没有运行日志;看部署日志用 garden logs --deploy")
        return
    print(rt["logs"] or "(暂无日志)")


def cmd_restart(args):
    slug = resolve_slug(args.slug)
    r = request("POST", f"/api/projects/{slug}/restart")
    print("✓ 已重启" + ("" if r.get("active") else "(服务未能进入运行态,garden logs 查看原因)"))


def cmd_rollback(args):
    slug = resolve_slug(args.slug)
    releases = request("GET", f"/api/projects/{slug}/releases")
    if not args.version:
        print("版本列表(garden rollback <version> 回滚):")
        for r in releases:
            mark = " ← 当前线上" if r["active"] else ""
            able = "" if r["deployable"] else " (不可回滚:当时未部署成功)"
            print(f"  {r['version']}  {r['notes'][:50]}{mark}{able}")
        return
    r = request("POST", f"/api/projects/{slug}/rollback", {"version": args.version})
    print(f"✓ 已回滚到 {r['version']}  {SERVER}/seed/{slug}/")


def cmd_env(args):
    slug = resolve_slug(args.slug)
    p = request("GET", f"/api/projects/{slug}")
    if not p.get("is_owner"):
        die("只有项目 owner 能管理环境变量")
    current: dict[str, str] = {}
    for line in (p.get("env_vars") or "").splitlines():
        if "=" in line and not line.strip().startswith("#"):
            k, _, v = line.partition("=")
            current[k.strip()] = v.strip()

    if args.action == "list":
        if not current:
            print("(未配置环境变量)")
        for k, v in current.items():
            shown = v[:3] + "***" if len(v) > 6 else "***"
            print(f"{k}={shown}")
        return
    if args.action == "set":
        if not args.pairs:
            die("用法: garden env set KEY=VALUE [KEY2=VALUE2 ...]")
        for pair in args.pairs:
            if "=" not in pair:
                die(f"格式错误: {pair} (应为 KEY=VALUE)")
            k, _, v = pair.partition("=")
            current[k.strip()] = v
    elif args.action == "unset":
        for k in args.pairs:
            current.pop(k, None)
    text = "\n".join(f"{k}={v}" for k, v in current.items())
    r = request("PATCH", f"/api/projects/{slug}/settings", {"env_vars": text})
    print("✓ 已保存" + (";" + r["hint"] if r.get("hint") else ",已自动生效"))


def cmd_open(args):
    slug = resolve_slug(args.slug)
    url = f"{SERVER}/seed/{slug}/"
    print(url)
    try:
        webbrowser.open(url)
    except Exception:
        pass


def cmd_agentmd(_args):
    print(request("GET", "/static/cli/AGENTS.md", auth=False))


# ---------- 入口 ----------


def main():
    parser = argparse.ArgumentParser(prog="garden", description="VAST Garden CLI")
    sub = parser.add_subparsers(dest="cmd")

    sub.add_parser("login")
    sub.add_parser("logout")
    sub.add_parser("whoami")
    sub.add_parser("list")
    sub.add_parser("agentmd")

    p = sub.add_parser("deploy")
    p.add_argument("--slug", default="")
    p.add_argument("--title", default="")
    p.add_argument("--desc", default="")
    p.add_argument("--tags", default="")

    for name in ("redeploy", "status", "restart", "open"):
        p = sub.add_parser(name)
        p.add_argument("slug", nargs="?", default="")

    p = sub.add_parser("logs")
    p.add_argument("slug", nargs="?", default="")
    p.add_argument("--deploy", action="store_true", help="查看最近一次部署日志")

    p = sub.add_parser("rollback")
    p.add_argument("slug_or_version", nargs="?", default="")
    p.add_argument("version_arg", nargs="?", default="")

    p = sub.add_parser("env")
    p.add_argument("action", choices=["list", "set", "unset"])
    p.add_argument("pairs", nargs="*")
    p.add_argument("--slug", default="")

    args = parser.parse_args()
    if not args.cmd:
        parser.print_help()
        return

    if args.cmd == "rollback":
        # rollback [version] (slug 取项目目录) 或 rollback <slug> <version>
        if args.version_arg:
            args.slug, args.version = args.slug_or_version, args.version_arg
        else:
            known = load_project().get("slug", "")
            if known and args.slug_or_version and args.slug_or_version != known:
                args.slug, args.version = "", args.slug_or_version
            else:
                args.slug, args.version = args.slug_or_version or "", ""

    handlers = {
        "login": cmd_login, "logout": cmd_logout, "whoami": cmd_whoami,
        "deploy": cmd_deploy, "redeploy": cmd_redeploy, "list": cmd_list,
        "status": cmd_status, "logs": cmd_logs, "restart": cmd_restart,
        "rollback": cmd_rollback, "env": cmd_env, "open": cmd_open,
        "agentmd": cmd_agentmd,
    }
    handlers[args.cmd](args)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n已取消")
        sys.exit(130)
