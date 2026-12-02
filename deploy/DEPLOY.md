# Put GrabBox on a server

GrabBox needs a Node server that stays running and a disk for pages and files, so use a VPS. Replace `grabbox.example.com` and `YOUR_SERVER_IP` with your own.

HTTPS is required: the Key Vault does not work without it.

## Before you start
1. Add a DNS record: type `A`, name `grabbox`, value `YOUR_SERVER_IP`.
2. On the server, see what already uses the web ports:
```bash
docker ps
ss -tlnp | grep -E ':(80|443) '
```

## Copy the files and set the settings
From the project folder on your PC (Git Bash):
```bash
ssh root@YOUR_SERVER_IP "mkdir -p /opt/grabbox"
tar czf - server.js package.json public deploy .dockerignore | ssh root@YOUR_SERVER_IP "tar xzf - -C /opt/grabbox"
```
On the server:
```bash
cd /opt/grabbox/deploy
cp env.example .env
openssl rand -hex 24        # copy the result into OWNER_KEY in .env
nano .env                   # set DOMAIN and OWNER_KEY
chmod 600 .env
```

## Then pick one

### A. The server runs Coolify (Traefik already owns ports 80 and 443)
```bash
docker compose -f docker-compose.coolify.yml up -d --build
```
The certificate is created automatically. This was run and tested on a Coolify server.

Traefik cuts off uploads that take longer than 60 seconds unless you change its settings.

### B. A plain server with nginx
These files have not been run.
```bash
docker compose up -d --build
apt install -y nginx certbot python3-certbot-nginx
cp nginx-grabbox.conf /etc/nginx/sites-available/grabbox
ln -s /etc/nginx/sites-available/grabbox /etc/nginx/sites-enabled/grabbox
nano /etc/nginx/sites-available/grabbox     # set server_name
nginx -t && systemctl reload nginx
certbot --nginx -d grabbox.example.com --redirect --hsts
```

## Check
1. Open your address and save a test page. It asks for the owner key.
2. Open the page in a private window. You can read it; saving asks for the key.

## Later
In the commands below, add `-f docker-compose.coolify.yml` if you used option A.

Update: copy the files again, then `docker compose up -d --build`.

Back up saved pages:
```bash
docker compose stop
docker compose cp grabbox:/app/data ./backup-$(date +%F)
docker compose start
```

Remove: `docker compose down` keeps saved pages. Adding `-v` deletes them.

## No VPS?
Upload only the contents of `public/` to any static web host. The HTML Studio and Key Vault work there. Shared pages do not.
