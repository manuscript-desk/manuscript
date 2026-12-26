# Security policy

## Reporting a vulnerability

Please do not report security issues in public issues, pull requests, or discussions.

Report them privately in one of these ways:

- Email [manuscriptdesk@agentmail.to](mailto:manuscriptdesk@agentmail.to).
- Use GitHub private vulnerability reporting: open the Security tab at <https://github.com/manuscript-desk/manuscript> and choose "Report a vulnerability".

Include what you found, the affected version or commit, steps to reproduce, and the impact you expect.
You will get an acknowledgement within 72 hours.
Please give the maintainer time to fix the issue before you disclose it.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.x (pre-1.0) | Yes, latest release only |

Before 1.0, only the latest release receives security fixes.

## Security model

Manuscript is a local-first application designed around the following controls:

- The server binds to `127.0.0.1` and answers only requests whose `Host` is `localhost`, `127.0.0.1`, or `[::1]`.
- It rejects requests that the browser marks as cross-site, and requests whose `Origin` does not match the app's own origin.
- State-changing requests must be sent as `application/json`.
- The MCP endpoint at `/api/mcp` applies the same localhost and origin checks.
- Manuscript sends no telemetry and requires no cloud sign-in.
- Manuscript does not ask for or store model API keys.
  Your coding agent talks to its own model provider with its own credentials.
  If a later release adds optional bring-your-own-key support, keys must be stored in the operating system's credential store, never in the repository or in plain-text project files.

## Threat boundaries

- Manuscript trusts processes running as the same user on the same machine.
  Any local process can reach the localhost server, so do not run it on a shared or multi-user machine you do not trust.
- Do not expose the server to a network, for example by binding it to `0.0.0.0`, putting it behind a reverse proxy, or forwarding the port.
- Content that agents read, such as papers and web pages, can contain instructions aimed at the agent.
  Treat agent actions as proposals and review changes before approving them.
- Your coding agent's own permissions and network access are outside Manuscript's control.
