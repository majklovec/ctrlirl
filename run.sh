# client
sudo REMOTE_TOKEN=token bun client/backend/client.ts --port 8085 --remote ws://127.0.0.1:8090/device --role encoder --pipelines ./pipeline/
# client
sudo REMOTE_TOKEN=token bun client/backend/client.ts --port 8086 --remote ws://127.0.0.1:8090/device --role relay
# server
bun server/main.ts --device-token token --ui-user majkl --ui-password heslo
