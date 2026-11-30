# Build from the runtime directory: docker build -f Dockerfile preview
FROM debian:bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3-aiohttp python3-asyncssh snmp \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/visualnms
COPY collector.py device_access.py inband_transport.py server.py terminal_ws.py ./
COPY web/ ./web/
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp
USER 65532:65532
ENTRYPOINT ["/usr/bin/python3", "server.py"]
CMD ["--config", "/etc/visualnms/inventory.json", "--community-file", "/etc/visualnms/snmp-community"]
