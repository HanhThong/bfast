# What Claude is signed in with

> **Status: built.** Read on 26 December 2026 from the pages linked here. They change; read them again before
> changing anything below.

**BFAST takes API keys and never the sign-in of a Claude plan.** Not a token of `claude setup-token` either, though
that is a string a user can copy.

## Why

Anthropic's [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) page, *Authentication and
credential use*, says of whoever builds a product:

> developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude
> account must complete through Anthropic's own flow.

The [Usage Policy](https://www.anthropic.com/legal/aup) names "services that route requests through consumer
subscriptions" among what is not allowed, and the
[Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) is for API keys. `claude setup-token` itself is fine:
it is for a user who hands the token to Claude Code, in a script of their own. A field in BFAST that takes it makes
BFAST the one that collects and stores it, and the gate of an Isolated VM the one in between.

## What each part uses

| Part | Signed in with |
|---|---|
| `claude-cli`, the default provider | whatever the `claude` CLI has: the user's plan, by its own sign-in, which BFAST never sees. Or an API key given to BFAST, or `ANTHROPIC_API_KEY` |
| `claude-agent-sdk` | an API key. `CLAUDE_CODE_OAUTH_TOKEN` is taken out of what the SDK is started with |
| Implement, and an audit in Local Docker | the user's own Claude Code |
| An audit in an [Isolated VM](../audit/isolated-vm.md) | an API key: the one of **Set API Key for Isolated VM**, else the AI assistant's |

The Isolated VM has a key of its own because an API key given to the AI assistant is used by the CLI too, in place of
the plan. A key somebody puts in for one audit must not start paying for every ticket they write.

A variable the user set in their own environment is theirs. BFAST passes it on to the CLI like the rest of the
environment, and does not read it.

## Versions before 0.4.0

They had **Set AI OAuth token** and kept it under `bfast.claudeCodeOauthToken` in the secret storage. `aiModule.ts`
deletes that entry the first time it starts, and says so once.
