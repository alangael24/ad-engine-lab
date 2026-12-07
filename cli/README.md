# `@creativerush/cli` — Official CreativeRush AI CLI & MCP Client

Zero-dependency Node 20+ CLI for **CreativeRush AI**. Generate complete 1-minute vertical video ads, LATAM voiceovers, Meta Safe Zone captions, and rendered MP4s directly from your terminal, CI pipelines, **Claude Desktop**, **Claude Code**, **Cursor**, **ChatGPT**, **Codex**, or **OpenClaw**.

Every CLI command talks directly to CreativeRush's Hosted MCP endpoint (`POST https://creativerushai.com/api/mcp` via JSON-RPC 2.0 `tools/call`) and direct binary media upload endpoint (`POST https://creativerushai.com/api/upload`) — keeping 100% parity with the MCP server.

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

### 1. Explorar formatos ganadores, voces y estilos (sin login)
```bash
# Ver los 13 formatos creativos probados de Meta Ad Library
creativerush formats
creativerush formats --product-only
creativerush formats --category product_demo

# Listar voces LATAM verificadas
creativerush voices
creativerush voices --tag ecommerce --gender female

# Ver los 8 estilos de edición con Meta Safe Zone
creativerush styles
```

### 2. Subir foto/video de producto + Crear Preview + Renderizar MP4
```bash
# Opción A: Subir el producto explícitamente (jpg, png, webp, mp4, mov, webm, wav, mp3, m4a)
creativerush upload ./producto.jpg

# Opción B: Pasar el archivo local directo a preview (lo sube automáticamente vía POST /api/upload)
creativerush preview \
  --product ./producto.jpg \
  --format warehouse_gloved_unboxing \
  --brief "Anuncio vertical de 45s para suplemento Resilia con envío gratis en México" \
  --wait

# Renderizar el MP4 final y descargarlo localmente
creativerush render <PROJECT_ID> --wait --out ad.mp4
```

### Batch Rendering en Terminal (Agencias & Growth Teams)

Produce múltiples variaciones de hooks/formatos usando el mismo producto con `--json`:

```bash
#!/usr/bin/env bash
set -euo pipefail

# Sube la foto del producto una sola vez y reutiliza su storagePath
PRODUCT_PATH=$(creativerush upload ./producto.jpg --json | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.storagePath || '');")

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
    --product "$PRODUCT_PATH" \
    --format warehouse_gloved_unboxing \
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

| Command | Endpoint / MCP Tool | Description |
| --- | --- | --- |
| `creativerush login --token <tok> [--url <url>] [--no-verify]` | `get_account_balance` | Save token (`0600`) & verify account |
| `creativerush logout` | — | Clear stored API token |
| `creativerush balance` (alias `whoami`) | `get_account_balance` | Available/reserved video seconds & voice clone quota |
| `creativerush formats [--category <cat>] [--product-only]` | `list_ad_formats` | List all 13 proven Meta Ad Library creative formats (no login required) |
| `creativerush voices [--tag <t>] [--gender <g>]` | `list_voices` | List verified LATAM voices (no login required) |
| `creativerush styles` | `list_editing_styles` | List all 8 Meta Safe Zone editing styles (no login required) |
| `creativerush upload <local-file>` | `POST /api/upload` | Upload local image/video/audio file (`jpg`/`png`/`webp`/`mp4`/`mov`/`webm`/`wav`/`mp3`/`m4a`) |
| `creativerush preview --brief "<text>" [--product <file\|path>] [--format <id>] [options] [--wait]` | `POST /api/upload` + `create_ad_preview` + `get_production_status` | Create storyboard + voice preview (auto-uploads local `--product` file) |
| `creativerush render <project-id> [--wait] [--out file.mp4]` | `render_ad_video` + `get_production_status` | Render video, wait for completion, optionally download MP4 |
| `creativerush status <project-id> [--production-id <id>]` | `get_production_status` | Check live production/preview status |
| `creativerush mcp-config [--client ...] [--reveal]` | — | Print MCP config for `claude`, `cursor`, `claude-code`, `chatgpt`, `generic` |
| `creativerush --help` / `--version` | — | Show help or CLI version |
