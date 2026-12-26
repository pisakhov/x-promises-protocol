"""End-to-end test for the Google ADK XppCallbacks adapter (no paid model calls).

Runs a lightweight simulated flow with stdlib Python, and—when `google-adk` is
installed—also verifies against the real `LlmAgent`, `LoopAgent`, and `InMemoryRunner`
using a fake `BaseLlm`.
"""

from __future__ import annotations

import asyncio
import json
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from xpp_callbacks import LlmResponse, XPP_BIN, XppCallbacks, _make_content


@dataclass
class FakeActions:
    escalate: bool = False


@dataclass
class FakeCallbackContext:
    agent_name: str
    state: dict = field(default_factory=dict)
    actions: FakeActions = field(default_factory=FakeActions)


def _get_promise(store: Path, pid: str) -> dict:
    proc = subprocess.run(
        ["node", str(XPP_BIN), "show", pid, "--store", str(store)],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout)


def test_simulated_callbacks_flow() -> None:
    with tempfile.TemporaryDirectory(prefix="xpp-adk-test-") as tmp:
        tmp_path = Path(tmp)
        store = tmp_path / "promises.json"
        artifact = tmp_path / "output.json"

        # 1. Standalone LlmAgent mode: refuses premature "done" by replacing LlmResponse & breaking promise
        cb = XppCallbacks(
            store_path=str(store),
            handoff_evidence={
                "researcher": {
                    "expect": "Write output.json",
                    "deadline": "10m",
                    "file": str(artifact),
                }
            },
        )
        ctx = FakeCallbackContext(agent_name="researcher")
        assert cb.before_agent_callback(callback_context=ctx) is None
        assert ctx.state["xpp_ui_url"] == "http://127.0.0.1:7420"

        open_list = cb._open_promises("researcher")
        assert len(open_list) == 1
        pid = open_list[0]["id"]

        replaced = cb.after_model_callback(
            callback_context=ctx,
            llm_response=LlmResponse(content=_make_content("All finished!")),
        )
        assert replaced is not None
        text = replaced.content.parts[0].text
        assert 'XPP refused "done"' in text
        assert "127.0.0.1:7420" in text
        assert _get_promise(store, pid)["state"] == "broken"

        # 2. LoopAgent mode: keeps iterating (escalate=False) until evidence passes, then escalates & keeps
        loop_cb = XppCallbacks(store_path=str(store), loop_mode=True)
        p2 = loop_cb.record_promise(
            to="builder",
            expect="Write output.json",
            deadline="10m",
            file=str(artifact),
        )
        loop_ctx = FakeCallbackContext(agent_name="builder")

        r1 = loop_cb.after_model_callback(
            callback_context=loop_ctx,
            llm_response=LlmResponse(content=_make_content("Done")),
        )
        assert r1 is not None
        loop_cb.after_agent_callback(callback_context=loop_ctx)
        assert loop_ctx.actions.escalate is False
        assert _get_promise(store, p2["id"])["state"] == "open"

        artifact.write_text('{"ok": true}\n', encoding="utf-8")
        r2 = loop_cb.after_model_callback(
            callback_context=loop_ctx,
            llm_response=LlmResponse(content=_make_content("Wrote output.json")),
        )
        assert r2 is None
        loop_cb.after_agent_callback(callback_context=loop_ctx)
        assert loop_ctx.actions.escalate is True
        assert _get_promise(store, p2["id"])["state"] == "kept"


def test_real_adk_if_installed() -> bool:
    try:
        from google.adk.agents import LlmAgent, LoopAgent
        from google.adk.models.base_llm import BaseLlm
        from google.adk.models.llm_response import LlmResponse as AdkLlmResponse
        from google.adk.runners import InMemoryRunner
        from google.genai import types
    except ImportError:
        return False

    class FakeAdkLlm(BaseLlm):
        model: str = "fake-llm"
        artifact_path: str = ""
        calls: int = 0

        async def generate_content_async(self, llm_request, stream=False):
            self.calls += 1
            if self.calls == 2 and self.artifact_path:
                Path(self.artifact_path).write_text("created on retry\n", encoding="utf-8")
            yield AdkLlmResponse(
                content=types.Content(
                    role="model",
                    parts=[types.Part(text=f"Attempt {self.calls} done!")],
                )
            )

    async def _run() -> None:
        with tempfile.TemporaryDirectory(prefix="xpp-adk-real-") as tmp:
            tmp_path = Path(tmp)
            store = tmp_path / "promises.json"
            artifact = tmp_path / "adk.txt"

            cb = XppCallbacks(store_path=str(store), loop_mode=True)
            p = cb.record_promise(
                to="adk_worker",
                expect="Create adk.txt",
                deadline="10m",
                file=str(artifact),
            )
            llm = FakeAdkLlm(artifact_path=str(artifact))
            worker = LlmAgent(
                name="adk_worker",
                model=llm,
                instruction="Create the file.",
                before_agent_callback=cb.before_agent_callback,
                after_model_callback=cb.after_model_callback,
                after_agent_callback=cb.after_agent_callback,
            )
            loop = LoopAgent(name="verified_loop", sub_agents=[worker], max_iterations=3)
            runner = InMemoryRunner(agent=loop, app_name="xpp_test")
            session = await runner.session_service.create_session(app_name="xpp_test", user_id="u1")
            events = []
            async for ev in runner.run_async(
                user_id="u1",
                session_id=session.id,
                new_message=types.Content(role="user", parts=[types.Part(text="Go")]),
            ):
                if ev.content and ev.content.parts:
                    events.append(ev.content.parts[0].text)
            assert llm.calls == 2
            assert any('XPP refused "done"' in t for t in events)
            assert _get_promise(store, p["id"])["state"] == "kept"

    asyncio.run(_run())
    return True


if __name__ == "__main__":
    test_simulated_callbacks_flow()
    ran_real = test_real_adk_if_installed()
    mode = "simulated + real google-adk (fake model)" if ran_real else "simulated"
    print(f"ok - google-adk callbacks flow passed ({mode})")
