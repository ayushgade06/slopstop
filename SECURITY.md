# Security

Report vulnerabilities privately through GitHub Security Advisories on this repository
(Security → Report a vulnerability). Please do not open public issues for bypasses.

In scope: bypasses of a rule for an action it claims to cover, hook crashes that fail open,
secrets persisted unredacted, the local API being reachable or writable from another origin,
and anything in the public playground that stores or leaks input.

Design notes:
- Slopstop only adds friction: it never auto-allows a tool call.
- On internal errors and unreachable sources it applies `failPolicy` (default HOLD).
- Hallucinated package names we harvest are published only as salted hashes, and we never register them.
- Test fixtures use `example.invalid` hosts and fake keys only.
