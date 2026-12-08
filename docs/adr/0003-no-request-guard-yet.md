# ADR 0003: No request guard on the web app until login and access control are built

Status: accepted, 2026-12-08

The web app (`npm start`) has no login and no Host or Origin check on its routes, even though some routes delete a
**Recording folder** or open a browser. In the architecture review (2026-12-08) an Origin-must-match-Host guard and a
configurable listening host were considered and rejected. The project owner judged that they would get in the way of
the core Recording feature, and chose to keep the app a local tool for now. Security, meaning authentication,
authorization and Host checking, will be designed as one piece of work later, not added route by route. Until then the
server keeps listening on `127.0.0.1` only.

## Considered Options

- **Origin must match Host:** blocks other websites from calling the app from the person's browser, but not DNS
  rebinding.
- **Host allowlist, with `WEBCRAWLER_HOST` / `WEBCRAWLER_ALLOWED_HOSTS`:** also blocks DNS rebinding, but needs
  configuration.
- **Access token for a non-local host:** needed only once the app is exposed beyond this computer.

## Consequences

A malicious website the person visits while the app is running could, in principle, reach its routes through DNS
rebinding. Exposing the app beyond `127.0.0.1` requires the security work first.
