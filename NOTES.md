# Where the AI was wrong

* *Step 1:* Claude Code said nothing was listening on :3000 and :4000 after it stopped the dev servers. They were still running and holding both ports. It came out when the Step 2 `npm run dev` failed to start.
* *Step 2:* It capped passwords at 72 characters even though its own explanation said bcrypt truncates at 72 bytes, so multi-byte passwords would still be cut off. I caught it reviewing the Step 2 report.
