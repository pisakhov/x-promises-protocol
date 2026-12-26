"""Thin Google ADK Python callbacks adapter for XPP (X Promises Protocol).

Follows the official Google ADK callbacks contract (exact keyword parameter names):
https://adk.dev/callbacks/types-of-callbacks/

- `before_agent_callback(callback_context)`: records a promiser-configured promise
  if present and stores active IDs in `callback_context.state`.
- `before_tool_callback(tool, args, tool_context)`: records a promise on configured
  delegation tool calls (using promiser-defined evidence, NEVER worker replies).
- `after_model_callback(callback_context, llm_response)`: when a worker returns a
  final text response (no function calls), runs stored evidence checks. If evidence
  fails, replaces the premature "done" response with a refusal pointing to the shared
  XPP UI (http://127.0.0.1:7420).
- `after_agent_callback(callback_context)`: final check; when `loop_mode=True`
  (inside an ADK `LoopAgent`), sets `callback_context.actions.escalate = True` only
  when all evidence passes.
"""

from __future__ import annotations

import json
import os
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any

try:
    from google.adk.models import LlmResponse
    from google.genai import types as genai_types
except ImportError:  # Lightweight fallback for tests without google-adk installed
    genai_types = None

    @dataclass
    class _FallbackPart:
        text: str | None = None
        function_call: Any = None

    @dataclass
    class _FallbackContent:
        role: str
        parts: list[_FallbackPart]

    @dataclass
    class LlmResponse:  # type: ignore[no-redef]
        content: _FallbackContent | None = None


XPP_BIN = Path(__file__).resolve().parent.parent / "core" / "bin" / "xpp.mjs"


def _make_content(text: str) -> Any:
    if genai_types is not None:
        return genai_types.Content(role="model", parts=[genai_types.Part(text=text)])
    return _FallbackContent(role="model", parts=[_FallbackPart(text=text)])


def _make_llm_response(text: str) -> Any:
    return LlmResponse(content=_make_content(text))


def _has_function_call(llm_response: Any) -> bool:
    content = getattr(llm_response, "content", None)
    parts = getattr(content, "parts", None) or []
    return any(getattr(part, "function_call", None) is not None for part in parts)


class XppCallbacks:
    """ADK callback bundle that verifies XPP promises before accepting completion."""

    def __init__(
        self,
        worker: str | None = None,
        *,
        promiser: str = "google-adk",
        store_path: str | None = None,
        ui_port: int = 7420,
        auto_ui: bool = False,
        loop_mode: bool = False,
        handoff_evidence: dict[str, dict[str, Any]] | None = None,
    ) -> None:
        self.worker = worker
        self.promiser = promiser
        self.store_path = store_path or os.environ.get("XPP_STORE")
        self.ui_port = ui_port
        self.ui_url = f"http://127.0.0.1:{ui_port}"
        self.auto_ui = auto_ui
        self.loop_mode = loop_mode
        # Promiser-defined evidence map keyed by agent/tool name (never from worker replies).
        self.handoff_evidence = handoff_evidence or {}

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

    def _worker_for(self, callback_context: Any) -> str:
        return self.worker or getattr(callback_context, "agent_name", "worker")

    def _open_promises(self, worker: str) -> list[dict[str, Any]]:
        proc = self._run_xpp(["list", "--state", "open", "--to", worker, "--json"], check=True)
        return json.loads(proc.stdout)

    # Exact ADK keyword parameter name: callback_context
    def before_agent_callback(self, callback_context: Any) -> Any:
        worker = self._worker_for(callback_context)
        if worker in self.handoff_evidence and not self._open_promises(worker):
            spec = self.handoff_evidence[worker]
            self.record_promise(
                to=worker,
                expect=spec.get("expect", f"Complete {worker} task"),
                deadline=spec.get("deadline", "15m"),
                cmd=spec.get("cmd"),
                file=spec.get("file"),
                cwd=spec.get("cwd"),
            )
        state = getattr(callback_context, "state", None)
        if state is not None:
            state["xpp_ui_url"] = self.ui_url
        return None

    # Exact ADK keyword parameter names: tool, args, tool_context
    def before_tool_callback(self, tool: Any, args: dict[str, Any], tool_context: Any) -> Any:
        tool_name = getattr(tool, "name", str(tool))
        if tool_name in self.handoff_evidence:
            spec = self.handoff_evidence[tool_name]
            self.record_promise(
                to=spec.get("to", tool_name),
                expect=spec.get("expect", f"Complete {tool_name}"),
                deadline=spec.get("deadline", "15m"),
                cmd=spec.get("cmd"),
                file=spec.get("file"),
                cwd=spec.get("cwd"),
            )
        return None

    # Exact ADK keyword parameter names: callback_context, llm_response
    def after_model_callback(self, callback_context: Any, llm_response: Any) -> Any:
        if _has_function_call(llm_response):
            return None

        worker = self._worker_for(callback_context)
        open_promises = self._open_promises(worker)
        if not open_promises:
            return None

        failures: list[str] = []
        for p in open_promises:
            args = ["check", p["id"], "--json"]
            if self.loop_mode:
                args.append("--soft")
            proc = self._run_xpp(args)
            if proc.returncode != 0:
                outcome = json.loads(proc.stdout)
                detail = "; ".join(
                    r["summary"] for r in outcome["check"]["results"] if not r.get("ok")
                )
                failures.append(f"{p['id']} ({detail})")

        if not failures:
            return None

        if self.auto_ui:
            self.ensure_ui()
        return _make_llm_response(
            f'XPP refused "done" — missing evidence: {" | ".join(failures)}. '
            f"Shared UI: {self.ui_url}"
        )

    # Exact ADK keyword parameter name: callback_context
    def after_agent_callback(self, callback_context: Any) -> Any:
        worker = self._worker_for(callback_context)
        open_promises = self._open_promises(worker)
        if not open_promises:
            if self.loop_mode and getattr(callback_context, "actions", None) is not None:
                callback_context.actions.escalate = True
                if getattr(callback_context, "state", None) is not None:
                    callback_context.state["xpp_status"] = "kept"
            return None

        all_ok = True
        for p in open_promises:
            args = ["check", p["id"], "--json"]
            if self.loop_mode:
                args.append("--soft")
            proc = self._run_xpp(args)
            if proc.returncode != 0:
                all_ok = False

        if all_ok and self.loop_mode and getattr(callback_context, "actions", None) is not None:
            callback_context.actions.escalate = True
            if getattr(callback_context, "state", None) is not None:
                callback_context.state["xpp_status"] = "kept"
        return None
