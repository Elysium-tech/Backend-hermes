# Deploy — Backend (CI/CD)

Workflow ativo: `.github/workflows/ci-cd.yml`

## Pipeline

Disparos:
- `push` em `main`, `homolog` e `ci/setup-github-actions`;
- `pull_request` para `main` e `homolog`.

### Job `test-and-build`
- Node.js 22;
- `npm install --no-audit --no-fund`;
- `npx prisma generate`;
- `npm test` com envs de teste (`DATABASE_URL` dummy e `JWT_SECRET` com 32+ caracteres);
- `npm run build`.

### Job `deploy`
Roda em `push` para `main` ou `homolog`.

| Branch | Diretório no servidor | Serviço systemd |
|---|---|---|
| `main` | `/opt/hermes/backend` | `hermes-backend` |
| `homolog` | `/opt/hermes-homolog/backend` | `hermes-homolog-backend` |

Passos no servidor (via SSH):
1. lock com `flock /tmp/hermes-deploy.lock` (evita deploys concorrentes em servidor com pouca memória);
2. `git pull --ff-only origin <branch>`;
3. `npm install --no-audit --no-fund` + `npx prisma generate`;
4. `npx prisma migrate deploy`;
5. `NODE_OPTIONS=--max-old-space-size=1536 npm run build`;
6. `sudo systemctl restart <serviço>`.

## Secrets no GitHub

Em **Settings → Secrets and variables → Actions** (nos dois repositórios):

| Secret | Descrição |
|---|---|
| `SSH_PRIVATE_KEY` | Chave privada SSH usada no deploy (ex.: conteúdo de `~/.ssh/elysium_server`) |
| `SSH_HOST` | IP/hostname do servidor (ex.: `129.146.46.57`) |
| `SSH_USER` | Usuário SSH (ex.: `ubuntu`) |

## Pré-requisitos do servidor

- Repositório clonado em `/opt/hermes/backend` (e `/opt/hermes-homolog/backend` para homolog) com remote `origin` apontando para o GitHub, branch correta e `git fetch` via chave de deploy;
- `.env` de produção/homolog configurado em cada diretório (o workflow não sobrescreve o `.env`);
- Docker/banco: migrations do Prisma são aplicadas no deploy (`prisma migrate deploy`); o banco (Neon Postgres) precisa estar acessível pelo servidor;
- serviços systemd `hermes-backend` / `hermes-homolog-backend` criados;
- `sudo systemctl restart ...` sem senha para o usuário SSH (`sudo -n true` deve funcionar).

## Docker (alternativa local)

O repositório também tem `Dockerfile` + `docker-compose.yml` para rodar o backend em container localmente (com healthcheck em `/rtc/ice`):

```bash
docker network create elysium 2>/dev/null || true
cp .env.example .env   # preencha o .env
docker compose up --build -d
```

> O deploy de produção do GitHub Actions usa **systemd + git pull** no servidor; os arquivos Docker são uma alternativa para desenvolvimento/testes e para um deploy containerizado futuro.
