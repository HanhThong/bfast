#!/bin/bash
# What a terminal opens in the agents' container. Claude Code runs in tmux, so
# closing the terminal, or losing the connection, does not end the audit.
export HOME=/home/agent CLAUDE_CONFIG_DIR=/audit/claude TERM=${TERM:-xterm-256color} LANG=C.UTF-8
export ANTHROPIC_BASE_URL=http://127.0.0.1:8377
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1
# The gate puts the real one in its place, and nothing in here has it.
export ANTHROPIC_AUTH_TOKEN=held-by-the-gate
umask 002
if [ "${1:-}" != inside ]; then
	exec tmux -f /audit/bin/tmux.conf new-session -A -s audit "$0" inside
fi
cd /audit/source || exit 1
printf '\n  \033[1mIsolated VM\033[0m · Claude Code %s\n\n' "$(cut -d' ' -f1 /claude-version)"
printf '  It has no Docker and no network but Claude, and it does not ask before it acts.\n'
printf '  Closing this terminal does not stop it.\n\n'
read -r -p '  Press Enter to start the audit. '
claude --dangerously-skip-permissions "$(cat /audit/bin/sentence)"
printf '\n  Claude Code has ended. Press Enter to open that session again. '
read -r
while :; do
	claude --dangerously-skip-permissions --continue
	read -r -p '  Press Enter to open it again. '
done
