// The Assistant app's map: its one view, compiled by `ui-map-app` (from @chris/ui) into share/ui-map/assistant.json
// and merged into the system map (~/system/docs/system-map.md → App maps). No tools: the agent doesn't drive its own
// window (approvals and undo are the owner's). Plain literals only: the compiler reads this file, it never runs it.
import { defineHelp } from "@chris/ui/help";

export const chatHelp = defineHelp({
  id: "chat",
  kind: "view",
  title: "Assistant",
  description:
    "Conversations with the local agent. It acts only through agentd: what its tools return shows as cards under its reply (output, changes with Undo), and anything that needs your OK shows its plan with Approve and Deny (the notification answers the same request; the first answer wins).",
  howTo: [
    "Type a question or a task and press Enter (Shift+Enter for a new line)",
    "On an approval card, read the plan, then press Approve or Deny",
    "Press Undo on a change to put it back",
    "Ask for a change to a project repo's code: the agent's coding helper (OpenCode, with the model you picked) makes it in a separate copy, its steps show as they happen (Cancel stops it), then the diff with Accept (committed onto the repo's branch, not pushed or built), Discard, or Hand to Claude (branch kept, planner task added)",
    "Ask what's on your plan (or about a task): the planner's tasks show as a tree under the reply; click a task's status circle to check it off (or back on) in the planner, or its title to open it in the planner",
    "Pick an earlier conversation in the sidebar, or New conversation",
    "Under the message box, pick which model answers: one of this computer's (Ollama's models that can use tools) or a free cloud one (each Groq or Gemini model, once its key is in place); beside each cloud model, and on the picker's button for the chosen one, a small donut shows how much of its allowance is left now (the tighter of today's requests and this minute's tokens; the number is requests left today, the tooltip has both); a cloud model at its limit hands over to the next, and output that must stay on this computer is always answered on this computer",
  ],
});
