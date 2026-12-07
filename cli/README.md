# `@creativerush/cli` — Official CreativeRush AI CLI & MCP Client

Zero-dependency Node 20+ CLI for **CreativeRush AI**. Generate complete 1-minute vertical video ads, LATAM voiceovers, Meta Safe Zone captions, and rendered MP4s directly from your terminal, CI pipelines, **Claude Desktop**, **Claude Code**, **Cursor**, **ChatGPT**, **Codex**, or **OpenClaw**.

Every CLI command talks directly to CreativeRush's Hosted MCP endpoint (`POST https://creativerushai.com/api/mcp` via JSON-RPC 2.0 `tools/call`) — keeping 100% parity with the MCP server.

---

## Instalación / Installation

Requires **Node.js 20+** (zero runtime dependencies).

```bash
# Global install
npm install -g @creativerush/cli

# Or run directly without installing
npx @creativerush/cli --help
```

### Autenticación / Authentication

Consigue tu token `cr_live_...` en tu cuenta de [creativerushai.com](https://creativerushai.com) y guárdalo con permisos estrictos `0600` (`~/.config/creativerush/config.json`):

```bash
creativerush login --token cr_live_xxxxxxxxxxxxxxxx
creativerush balance
```

Variables de entorno opcionales / Optional environment overrides:
- `CREATIVERUSH_API_TOKEN` — token `cr_live_...` (ideal para CI/CD y agentes)
- `CREATIVERUSH_API_URL` — URL base (por defecto `https://creativerushai.com`)
- `CREATIVERUSH_CONFIG_DIR` — directorio de configuración (por defecto `~/.config/creativerush`)

> Todos los comandos aceptan `--json` para integrarse sin fricción con Claude Code, Codex, OpenClaw y scripts de automatización.

---

## Conectar con tu Agente IA / Connect to AI Clients (MCP)

Usa `creativerush mcp-config` para generar la configuración lista para copiar y pegar (el token aparece oculto por seguridad; agrega `--reveal` para mostrarlo completo):

### 1. Claude Code (1 comando)
```bash
creativerush mcp-config --client claude-code --reveal
```
Ejemplo generado:
```bash
claude mcp add --transport http creativerush https://creativerushai.com/api/mcp --header "Authorization: Bearer cr_live_YOUR_API_TOKEN"
```

### 2. Claude Desktop
```bash
creativerush mcp-config --client claude --reveal
```
Pega el resultado en `claude_desktop_config.json`:
```json
{
  "mcpServers": {
    "creativerush": {
      "url": "https://creativerushai.com/api/mcp",
      "headers": {
        "Authorization": "Bearer cr_live_YOUR_API_TOKEN"
      }
    }
  }
}
```

### 3. Cursor
```bash
creativerush mcp-config --client cursor --reveal
```
Pega en `.cursor/mcp.json` o en **Settings → MCP Servers**:
```json
{
  "mcpServers": {
    "creativerush": {
      "type": "http",
      "url": "https://creativerushai.com/api/mcp",
      "headers": {
        "Authorization": "Bearer cr_live_YOUR_API_TOKEN"
      }
    }
  }
}
```

### 4. ChatGPT (Developer Mode / Connectors)
```bash
creativerush mcp-config --client chatgpt --reveal
```
Configura el servidor MCP remoto en ChatGPT con:
- **URL:** `https://creativerushai.com/api/mcp`
- **Authentication:** `Bearer cr_live_YOUR_API_TOKEN`

---

## Flujo Rápido en Terminal / Terminal Quickstart

### Explorar catálogo (funciona incluso sin login)
```bash
# Listar voces LATAM verificadas
creativerush voices
creativerush voices --tag ecommerce --gender female

# Ver los 8 estilos de edición con Meta Safe Zone
creativerush styles

# Extraer marca, precio, beneficios y promptContext de una tienda
creativerush inspect https://mitienda.com/producto-estrella

# Clasificar URL de referencia (Meta Ad Library, TikTok, IG Reels, YouTube, MP4)
creativerush ref "https://www.facebook.com/ads/library/?id=1234567890"

# Estimar ruta de proveedor GPU y costo en MXN
creativerush route --category ugc_face --batch 15 --cold
```

### Generar Preview + Renderizar MP4 en 2 pasos
```bash
# 1. Crear storyboard + voz en off y esperar hasta awaiting_approval
creativerush preview \
  --brief "Anuncio UGC de 45s para serum de vitamina C con garantía de 30 días" \
  --voice latam_ugc_chica_mx \
  --style hormozi_bold \
  --seconds 45 \
  --aspect 9:16 \
  --hook "¿Tu piel se ve cansada al despertar?" \
  --wait

# 2. Aprobar, animar, renderizar y descargar el MP4 final
creativerush render <PROJECT_ID> --wait --out ./renders/serum-v1.mp4
```

### Batch Rendering en Terminal (Agencias & Growth Teams)

Produce múltiples variaciones de hooks/estilos en paralelo usando `--json` y `jq`:

```bash
#!/usr/bin/env bash
set -euo pipefail

HOOKS=(
  "3 errores que arruinan tu rutina de mañana"
  "Probé este sérum 14 días y esto pasó"
  "Por qué los dermatólogos recomiendan esta fórmula"
)

mkdir -p ./batch-ads

for i in "${!HOOKS[@]}"; do
  HOOK="${HOOKS[$i]}"
  echo ">>> Generating ad #$((i+1)): $HOOK"

  PROJECT_ID=$(creativerush preview \
    --brief "Anuncio vertical para sérum facial antioxidante, envío gratis en México" \
    --voice latam_ugc_chica_mx \
    --style hormozi_bold \
    --seconds 45 \
    --hook "$HOOK" \
    --wait \
    --json | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.projectId || d.project?.id || '');")

  creativerush render "$PROJECT_ID" \
    --wait \
    --out "./batch-ads/ad-$((i+1)).mp4"
done

echo "All batch ads rendered in ./batch-ads/"
```

---

## Referencia de Comandos / Command Reference

| Command | MCP Tool | Description |
| --- | --- | --- |
| `creativerush login --token <tok> [--url <url>] [--no-verify]` | `get_account_balance` | Save token (`0600`) & verify account |
| `creativerush logout` | — | Clear stored API token |
| `creativerush balance` (alias `whoami`) | `get_account_balance` | Available/reserved video seconds & voice clone quota |
| `creativerush voices [--tag <t>] [--gender <g>]` | `list_voices` | List verified LATAM voices (no login required) |
| `creativerush styles` | `list_editing_styles` | List all 8 Meta Safe Zone editing styles (no login required) |
| `creativerush inspect <website-url>` | `inspect_website` | Extract brand, price, benefits, trust signals & `promptContext` |
| `creativerush ref <reference-url>` | `resolve_reference_url` | Classify Meta Ad Library / TikTok / IG / YT / MP4 links |
| `creativerush route --category <cat> [--batch 15] [--cold]` | `estimate_ad_route` | Print routing provider decision & MXN cost estimate |
| `creativerush preview --brief "<text>" [options] [--wait]` | `create_ad_preview` + `get_production_status` | Create storyboard + voice preview, optionally wait for approval |
| `creativerush render <project-id> [--wait] [--out file.mp4]` | `render_ad_video` + `get_production_status` | Render video, wait for completion, optionally download MP4 |
| `creativerush status <project-id> [--production-id <id>]` | `get_production_status` | Check live production/preview status |
| `creativerush mcp-config [--client ...] [--reveal]` | — | Print MCP config for `claude`, `cursor`, `claude-code`, `chatgpt`, `generic` |
| `creativerush --help` / `--version` | — | Show help or CLI version |
