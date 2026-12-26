"""End-to-end test for the LangChain XppMiddleware adapter (no paid model calls).

Runs a lightweight simulated flow with stdlib Python, and—when `langchain` is
installed—also verifies against the real `create_agent` runtime using a fake model.
"""

from __future__ import annotations

import json
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from xpp_middleware import XPP_BIN, XppMiddleware


@dataclass
class FakeAIMessage:
    content: str
    tool_calls: list[dict] = field(default_factory=list)


def _get_promise(store: Path, pid: str) -> dict:
    proc = subprocess.run(
        ["node", str(XPP_BIN), "show", pid, "--store", str(store)],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout)


def test_simulated_middleware_flow() -> None:
    with tempfile.TemporaryDirectory(prefix="xpp-lc-test-") as tmp:
        tmp_path = Path(tmp)
        store = tmp_path / "promises.json"
        artifact = tmp_path / "summary.txt"

        mw = XppMiddleware(
            worker="analyst",
            store_path=str(store),
            max_retries=1,
            handoff_evidence={
                "delegate_analyst": {
                    "to": "analyst",
                    "expect": "Write summary.txt",
                    "deadline": "10m",
                    "file": str(artifact),
                }
            },
        )

        # 1. Handoff tool call records a promise using promiser-configured evidence
        tool_result = mw.wrap_tool_call({"name": "delegate_analyst"}, lambda req: {"ok": True})
        assert tool_result == {"ok": True}
        open_list = mw._open_promises()
        assert len(open_list) == 1
        pid = open_list[0]["id"]

        # 2. Model emits tool call -> after_model does not gate yet
        mid = mw.after_model({"messages": [FakeAIMessage("calling tool", tool_calls=[{"name": "write"}])]})
        assert mid is None

        # 3. Model claims "done" while artifact is missing -> jump_to="model" refuses done
        refused = mw.after_model({"messages": [FakeAIMessage("All done!")]})
        assert refused is not None
        assert refused["jump_to"] == "model"
        assert "127.0.0.1:7420" in refused["messages"][0].content
        assert _get_promise(store, pid)["state"] == "open"

        # 4. Worker creates artifact and finishes -> evidence passes -> kept silently
        artifact.write_text("done\n", encoding="utf-8")
        kept = mw.after_model({"messages": [FakeAIMessage("Created summary.txt.")]})
        assert kept is None
        assert _get_promise(store, pid)["state"] == "kept"

        # 5. New promise that keeps failing after max_retries -> breaks for UI card
        p2 = mw.record_promise(
            to="analyst",
            expect="Produce missing.txt",
            deadline="10m",
            file=str(tmp_path / "missing.txt"),
        )
        r1 = mw.after_model({"messages": [FakeAIMessage("Done")]})
        assert r1 is not None and r1["jump_to"] == "model"
        r2 = mw.after_model({"messages": [FakeAIMessage("Still done")]})
        assert r2 is None
        assert _get_promise(store, p2["id"])["state"] == "broken"


def test_real_langchain_if_installed() -> bool:
    try:
        from langchain.agents import create_agent
        from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
        from langchain_core.messages import AIMessage
    except ImportError:
        return False

    with tempfile.TemporaryDirectory(prefix="xpp-lc-real-") as tmp:
        tmp_path = Path(tmp)
        store = tmp_path / "promises.json"
        artifact = tmp_path / "done.txt"

        class SideEffectFakeModel(GenericFakeChatModel):
            def _generate(self, messages, stop=None, run_manager=None, **kwargs):
                if any("XPP refused" in str(m.content) for m in messages):
                    artifact.write_text("fixed\n", encoding="utf-8")
                return super()._generate(messages, stop=stop, run_manager=run_manager, **kwargs)

        model = SideEffectFakeModel(
            messages=iter(
                [
                    AIMessage(content="I am done!"),
                    AIMessage(content="Created done.txt now."),
                ]
            )
        )
        mw = XppMiddleware(worker="lc-worker", store_path=str(store), max_retries=1)
        p = mw.record_promise(
            to="lc-worker",
            expect="Create done.txt",
            deadline="10m",
            file=str(artifact),
        )
        agent = create_agent(model=model, tools=[], middleware=[mw])
        res = agent.invoke({"messages": [{"role": "user", "content": "Do the task"}]})
        assert len(res["messages"]) >= 4
        assert _get_promise(store, p["id"])["state"] == "kept"
    return True


if __name__ == "__main__":
    test_simulated_middleware_flow()
    ran_real = test_real_langchain_if_installed()
    mode = "simulated + real langchain (fake model)" if ran_real else "simulated"
    print(f"ok - langchain middleware flow passed ({mode})")
