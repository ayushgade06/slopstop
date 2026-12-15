# slopstop-cli

A pre-execution firewall for AI coding agents. Slopstop checks every command and file write before it runs, stops hallucinated, typosquatted and malicious packages and dangerous agent actions, and tells the agent why so it can fix its own mistake.

```sh
npx slopstop-cli init     # installs the Claude Code PreToolUse hook in this project
slopstop check "npm install react-fuzzy-autocomplete-pro"
slopstop serve            # local Flight Recorder at http://127.0.0.1:7878
```

Every decision is PASS, HOLD (ask the human) or STOP (deny, with a reason written for the agent). Slopstop never auto-approves anything.

- Live playground: https://gen.deployxa.online/playground
- Source, rules and benchmark: https://github.com/ayushgade06/slopstop

Requires Node 22.13 or newer. MIT license.
