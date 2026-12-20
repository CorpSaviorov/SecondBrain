# Remote access: Tailscale and VPS

English | [Русский](REMOTE.md)

By default the application binds only to 127.0.0.1:8877. Local MCP clients need nothing else.

| Need | Use |
| --- | --- |
| Same computer | Local endpoint |
| Laptop or phone accessing an online desktop | A: private Tailscale Serve |
| Always-online host | B: VPS |
| Cloud ChatGPT or Claude | OAuth gateway, not the dashboard |

**Never expose port 8877 or gateway control port 8788 directly to the internet.** The public gateway on 8787 is read-only and requires OAuth and owner approval. Set BRAIN_PUBLIC_ORIGIN to the exact authorized dashboard/MCP HTTPS origin; the application checks Host and Origin and continues binding to loopback.

## A. Private access with Tailscale

Install Tailscale on the host and client devices, sign in to the same trusted tailnet, enable HTTPS if prompted:

    winget install Tailscale.Tailscale
    tailscale serve --bg --https=8443 8877
    tailscale serve status

Set the actual reported URL in the host's environment:

    [Environment]::SetEnvironmentVariable('BRAIN_PUBLIC_ORIGIN','https://my-pc.tail1234.ts.net:8443','User')
    Stop-ScheduledTask 'SecondBrain Local Service'; Start-ScheduledTask 'SecondBrain Local Service'

For manual startup, restart npm start in a new terminal instead. Open the URL from a trusted tailnet device and connect a client:

    claude mcp add --transport http --scope user secondbrain https://my-pc.tail1234.ts.net:8443/mcp

The host must remain on. This is Serve, not Funnel.

## B. VPS deployment

Suggested starting size: Ubuntu 24.04, 1–2 vCPU, 2 GB RAM, 20 GB disk; size storage for your archive. Hosting providers can access disks, so use a trusted provider, SSH keys and restrict inbound access. Model API availability and payment depend on region/provider. Cards require compatible structured outputs (response_format: json_schema). Test one record before automating. Search works without a model.

Codex/Claude Code local sessions and notes need an explicit one-way sync to the VPS. IMAP, optional Telegram and exports can run on the server. Stop other Telegram pollers for the same bot. Browser account collectors need interactive Electron login; on a headless VPS consider official exports or run collection on your own computer and transfer the archive when appropriate. Regional restrictions may affect provider availability.

### 1. User and packages

    sudo adduser --disabled-password --gecos "" brain
    sudo apt update && sudo apt install -y git python3 python3-pip curl ufw

Install Node.js 24+ from a trusted distribution (the original guide uses the NodeSource 24.x installer). Verify node --version.

### 2. Application

    sudo -iu brain
    git clone https://github.com/CorpSaviorov/SecondBrain.git SecondBrain
    cd SecondBrain
    npm run setup && npm test && npm run check
    exit

All tests and demo checks should pass. Optionally install pypdf for PDF text using a suitable Python virtual environment (or distribution package).

### 3. Systemd service

    sudo cp /home/brain/SecondBrain/deploy/secondbrain.service /etc/systemd/system/
    sudo nano /etc/systemd/system/secondbrain.service
    sudo systemctl daemon-reload && sudo systemctl enable --now secondbrain
    curl -s http://127.0.0.1:8877/api/stats | head -c 80

Set BRAIN_PUBLIC_ORIGIN in the service to your actual address from step 4. For failures inspect journalctl -u secondbrain -n 50. Adapt service paths and permissions to the host without disabling protections unnecessarily.

### 4. Choose one access method

**B1: private Tailscale (recommended).** Install Tailscale from its official distribution instructions.

    sudo tailscale up
    sudo tailscale serve --bg --https=8443 8877
    tailscale serve status
    sudo ufw allow OpenSSH && sudo ufw enable

Use the reported HTTPS URL as BRAIN_PUBLIC_ORIGIN. Restrict tailnet access to trusted devices.

**B2: domain + Caddy + HTTP authentication.**

    sudo apt install -y caddy
    caddy hash-password
    sudo cp /home/brain/SecondBrain/deploy/Caddyfile.example /etc/caddy/Caddyfile
    sudo nano /etc/caddy/Caddyfile
    sudo systemctl reload caddy
    sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable

Configure the domain, DNS A record and password hash. Use HTTPS with authentication; do not expose 8877. After changing BRAIN_PUBLIC_ORIGIN:

    sudo systemctl daemon-reload && sudo systemctl restart secondbrain

Ensure SSH access is allowed before enabling the firewall.

### 5. Connect MCP clients

Tailscale:

    claude mcp add --transport http --scope user secondbrain https://vps.tail1234.ts.net:8443/mcp

For Caddy, configure the Authorization header with Basic followed by base64-encoded username:password. In PowerShell, generate the value locally with [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('me:password')).

    claude mcp add --transport http --scope user secondbrain https://brain.example.ru/mcp --header "Authorization: Basic <base64>"

Treat this header as a credential. Never paste the real value in public logs.

### 6. Transfer an existing database

Stop the service and make a consistent transfer of the entire store directory. Example from Windows:

    Stop-ScheduledTask 'SecondBrain Local Service'
    scp -r .\store brain@<server-ip>:/home/brain/SecondBrain/

On the VPS:

    sudo chown -R brain:brain /home/brain/SecondBrain/store
    sudo systemctl restart secondbrain

The directory includes mail credentials and model keys; restrict access and do not run two servers against the same database. Do not overwrite an existing destination archive without an explicit migration plan.

### 7. One-way session and note sync

Install Syncthing on both hosts (e.g. winget install Syncthing.Syncthing; sudo apt install syncthing; sudo systemctl enable --now syncthing@brain). Access the remote Syncthing dashboard privately through SSH:

    ssh -L 8384:127.0.0.1:8384 brain@<IP>

Open http://127.0.0.1:8384. Pair devices and set desktop folders to Send Only, with corresponding receiving folders on the server.

| Desktop | Server |
| --- | --- |
| %USERPROFILE%\.codex\sessions | /home/brain/.codex/sessions |
| %USERPROFILE%\.claude\projects | /home/brain/.claude/projects |
| Obsidian notes | /home/brain/notes |

Set BRAIN_OBSIDIAN_ROOT or Sources → Source folders (Папки источника). The standard collector polls every 15 minutes. Only sync data you intend to move to the VPS.

### 8. Backups

Schedule a consistent SQLite backup daily as the brain user with crontab -e:

    0 4 * * * cd /home/brain/SecondBrain && node app/tools/backup-db.mjs store/brain.sqlite backups/brain-$(date +\%F).sqlite

Set a retention policy separately after checking that backups are restorable. Backup store/assets/ separately; include secrets only in appropriately protected backups.

### 9. Update

    sudo -iu brain bash -c 'cd SecondBrain && git pull && npm run setup && npm test'
    sudo systemctl restart secondbrain

### 10. Cloud ChatGPT or Claude

The gateway requires public HTTPS while the dashboard remains private.

Tailscale:

    sudo -iu brain bash -c 'cd SecondBrain && npm run setup:gateway && npm run check:gateway && npm run gateway:setup'
    sudo tailscale funnel --bg 8787

Custom domain: use a dedicated MCP subdomain with OAuth rather than basic_auth, as in the second block of deploy/Caddyfile.example.

    sudo -iu brain bash -c 'cd SecondBrain && npm run setup:gateway && npm run check:gateway && npm run gateway:setup -- https://mcp.example.ru'

Install the gateway service:

    sudo cp /home/brain/SecondBrain/deploy/secondbrain-gateway.service /etc/systemd/system/
    sudo systemctl daemon-reload && sudo systemctl enable --now secondbrain-gateway

Create the client connector with https://<gateway-host>/mcp. Review the matching confirmation code and approve yourself:

    sudo -iu brain bash -c 'cd SecondBrain && npm run gateway:approve'

Check /healthz from a separate network. If the cloud platform cannot reach the gateway, the connector will not work.

## Security checklist

- Dashboard 8877 and control 8788 are not public.
- Dashboard is behind a trusted tailnet or authenticated HTTPS.
- Funnel exposes only gateway 8787.
- SSH uses keys and access is restricted.
- Backups are protected and restore-tested.
