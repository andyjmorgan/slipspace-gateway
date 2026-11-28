# Retired agent routing

Automatic subagent classification and model pinning have been removed from SlipSpace and Arbiter. Requests use the normal configuration bindings and rules; subagent identity does not trigger an advisor call or model override.

The Agent Routing pages, advisor endpoint, judgement and savings APIs, routing contracts, and configuration fields have been removed. Session discovery, conversation trees, subagent spans, and tool-call telemetry remain available.

Before deploying this version, remove `advisors` and per-configuration `agent_routing` blocks from gateway YAML, and the `advise` block from Arbiter YAML. Arbiter rejects unknown configuration fields at startup. Gateway YAML no longer reads or persists routing fields.

Migration 21 remains in the immutable migration history. Its historical `advise_audit` data is left in place, with no runtime readers or writers; this change does not drop database tables or deploy services.
