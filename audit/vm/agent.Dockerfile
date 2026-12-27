# The container the agents run in, inside the virtual machine. It has no network:
# docs/audit/isolated-vm.md §The agents.
FROM node:24-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git jq less procps python3 ripgrep tmux \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g @anthropic-ai/claude-code && claude --version > /claude-version
# Not 1000: that one looks after the virtual machine, and may use its Docker.
RUN useradd --uid 2000 --gid 1000 --no-create-home --home-dir /home/agent agent
