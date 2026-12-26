"""Thin LangChain v1 AgentMiddleware adapter for XPP (X Promises Protocol).

Matches LangChain's official middleware API:
https://docs.langchain.com/oss/python/langchain/middleware/custom

- Uses `after_model` with `can_jump_to=["model"]` to refuse "done" when stored
  evidence fails, jumping back to the model up to `max_retries` times before
  breaking the promise for the human UI card.
- Optional `wrap_tool_call` records handoff promises using promiser-configured
  evidence rules (NEVER from worker replies).
- Surfaces or ensures the shared localhost XPP UI (http://127.0.0.1:7420).
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from typing import Any, Callable

try:
    from langchain.agents.middleware import AgentMiddleware, hook_config
    from langchain.messages import HumanMessage
except ImportError:  # Lightweight fallback for environments without langchain installed

    class AgentMiddleware:  # type: ignore[no-redef]
        pass

    def hook_config(**_kwargs: Any) -> Callable[[Callable[..., Any]], Callable[..., Any]]:  # type: ignore[no-redef]
        def _decorator(fn: Callable[..., Any]) -> Callable[..., Any]:
            return fn

        return _decorator

    class HumanMessage:  # type: ignore[no-redef]
        def __init__(self, content: str):
            self.content = content
            self.type = "human"


XPP_BIN = Path(__file__).resolve().parent.parent / "core" / "bin" / "xpp.mjs"


class XppMiddleware(AgentMiddleware):
    """Gate LangChain agent completion on stored XPP promise evidence."""

    def __init__(
        self,
        worker: str,
        *,
        promiser: str = "langchain",
        store_path: str | None = None,
        ui_port: int = 7420,
        auto_ui: bool = False,
        max_retries: int = 1,
        handoff_evidence: dict[str, dict[str, Any]] | None = None,
    ) -> None:
        super().__init__()
        self.worker = worker
        self.promiser = promiser
        self.store_path = store_path or os.environ.get("XPP_STORE")
        self.ui_port = ui_port
        self.ui_url = f"http://127.0.0.1:{ui_port}"
        self.auto_ui = auto_ui
        self.max_retries = max_retries
        # Promiser-defined evidence map keyed by handoff tool name (never from worker replies).
        self.handoff_evidence = handoff_evidence or {}
        self._retry_counts: dict[str, int] = {}

    def _run_xpp(self, args: list[str], *, check: bool = False) -> subprocess.CompletedProcess[str]:
        cmd = ["node", str(XPP_BIN), *args]
        if self.store_path:
            cmd.extend(["--store", str(self.store_path)])
        return subprocess.run(cmd, capture_output=True, text=True, check=check)

    def ensure_ui(self, *, open_browser: bool = False) -> str:
        args = ["ui", "--ensure", "--port", str(self.ui_port)]
        if open_browser:
            args.append("--open")
        self._run_xpp(args)
        return self.ui_url

    def record_promise(
        self,
        *,
        to: str,
        expect: str,
        deadline: str = "15m",
        cmd: str | None = None,
        file: str | None = None,
        cwd: str | None = None,
    ) -> dict[str, Any]:
        args = [
            "promise",
            "--from",
            self.promiser,
            "--to",
            to,
            "--expect",
            expect,
            "--deadline",
            deadline,
            "--json",
        ]
        if cmd:
            args.extend(["--cmd", cmd])
        if file:
            args.extend(["--file", file])
        if cwd:
            args.extend(["--cwd", cwd])
        proc = self._run_xpp(args, check=True)
        if self.auto_ui:
            self.ensure_ui()
        return json.loads(proc.stdout)

    def _open_promises(self) -> list[dict[str, Any]]:
        proc = self._run_xpp(["list", "--state", "open", "--to", self.worker, "--json"], check=True)
        return json.loads(proc.stdout)

    def wrap_tool_call(self, request: Any, handler: Callable[[Any], Any]) -> Any:
        tool_name = getattr(request, "tool_name", None) or (
            request.get("name") if isinstance(request, dict) else None
        )
        if tool_name and tool_name in self.handoff_evidence:
            spec = self.handoff_evidence[tool_name]
            self.record_promise(
                to=spec.get("to", tool_name),
                expect=spec.get("expect", f"Complete {tool_name}"),
                deadline=spec.get("deadline", "15m"),
                cmd=spec.get("cmd"),
                file=spec.get("file"),
                cwd=spec.get("cwd"),
            )
        return handler(request)

    @hook_config(can_jump_to=["model"])
    def after_model(self, state: dict[str, Any], runtime: Any = None) -> dict[str, Any] | None:
        messages = state.get("messages") or []
        if not messages:
            return None
        last = messages[-1]
        # Let tool calls execute before checking completion evidence.
        if getattr(last, "tool_calls", None):
            return None

        open_promises = self._open_promises()
        if not open_promises:
            return None

        retry_failures: list[str] = []
        for p in open_promises:
            pid = p["id"]
            retries = self._retry_counts.get(pid, 0)
            can_retry = retries < self.max_retries
            args = ["check", pid, "--json"]
            if can_retry:
                args.append("--soft")
            proc = self._run_xpp(args)
            if proc.returncode == 0:
                self._retry_counts.pop(pid, None)
                continue

            outcome = json.loads(proc.stdout)
            detail = "; ".join(
                r["summary"] for r in outcome["check"]["results"] if not r.get("ok")
            )
            if can_retry:
                self._retry_counts[pid] = retries + 1
                retry_failures.append(f"{pid} ({detail})")
            else:
                self._retry_counts.pop(pid, None)

        if retry_failures:
            if self.auto_ui:
                self.ensure_ui()
            return {
                "messages": [
                    HumanMessage(
                        content=(
                            f'XPP refused "done" — missing evidence: {" | ".join(retry_failures)}. '
                            f"Fix the missing evidence before finishing. Shared UI: {self.ui_url}"
                        )
                    )
                ],
                "jump_to": "model",
            }

        # Either all kept, or retries exhausted (broken promises are now visible in shared UI).
        if self.auto_ui:
            self.ensure_ui()
        return None
