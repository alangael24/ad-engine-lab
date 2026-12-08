# CreativeRush AI — Pipeline de Datasets y Entrenamiento LoRA (`MiniMax-H3-Image`)

Scripts limpios de curación, control de calidad (QC), ingesta de videos UGC reales, captioning con guardrails de `src/concept-playbooks.js` y entrenamiento LoRA en **Google Colab H100 / A100 80GB**.

> **Regla de almacenamiento:** Nunca guardes imágenes, videos ni `.safetensors` dentro del repo git (`creativerush-edicion`). Todos los datasets y diagnósticos viven en `/Users/alan/creativerush-datasets/`.

---

## 1. Diagnóstico Empírico Base (`H3ImageWorker` 6-step)

Antes de gastar compute units en Colab, probamos los 4 estilos 3D directo en `H3ImageWorker` base (`768×1344`, `$0.04 MXN/img`):

| Estilo | Calidad Base en H3-Image | ¿Requiere LoRA? | Prioridad |
|---|---|---|---|
| `zack_d_3d` | **5.5 / 10** (drift a foto estudio + error de 3 manos en poses complejas) | **SÍ (crítico)** | **#1** |
| `ugc_latam_iphone_v1` | Bueno base, pero un LoRA real de iPhone LATAM elimina 100% look IA | **SÍ (alto impacto comercial)** | **#1 / #2** |
| `claymation` | **9.2 / 10** (plastilina mate + tela tejida brutales; solo pulir humo/manos) | Opcional (LoRA ligero rank 16) | #3 |
| `skeleton_3d` | **9.5 / 10** (esqueleto marfil + ojos caricatura + baño fotorrealista brutales) | Opcional (solo para lock 100% de cráneo) | #4 |
| `crochet_3d` | **9.6 / 10** (diorama 100% estambre + bolitas flotantes + luz ventana perfectos) | **NO necesita LoRA** (listo hoy) | — |

---

## 2. Comandos Rápidos

### A) Correr QC estricto sobre cualquier carpeta de imágenes
```bash
uv run --with pillow --with numpy python3 training/dataset_qc.py \
  --input /ruta/a/raw_images \
  --output /Users/alan/creativerush-datasets/ugc_latam_iphone_v1 \
  --target-size 768x1344 \
  --min-short-side 768 \
  --min-laplacian 55 \
  --dedup-hamming 6 \
  --prefix ugc_latam \
  --title "UGC LATAM iPhone v1"
```
Genera `qc_report.json` + galería visual interactiva `gallery.html` (pestañas **Passed** y **Rejected** con motivo exacto por imagen).

### B) Ingestar una carpeta de videos UGC reales de iPhone / TikTok en 1 comando
```bash
uv run --with pillow --with numpy python3 training/ingest_ugc_videos.py \
  --videos /ruta/a/mis_videos_ugc \
  --output /Users/alan/creativerush-datasets/ugc_latam_iphone_v1 \
  --crop-tiktok-safe \
  --caption-mode structured
```
Usa `ffmpeg` con detección de cambio de escena + recorte seguro evitando subtítulos TikTok/Reels + `dataset_qc.py` (desenfoque, barras negras, collages, deduplicación dHash/pHash) + `caption_dataset.py` automático.

### C) Generar y auditar captions (con leyes estrictas de `concept-playbooks.js`)
Trigger words oficiales:
- `ugc_latam` → **`cr_ugc_latam`**
- `zack_d_3d` → **`cr_zackd_3d`** (prohíbe `"stage"`, exige fondo degradado infinito / cutaway)
- `claymation` → **`cr_claymation`** (exige physicality tail y cero uñas realistas)
- `crochet_3d` → **`cr_crochet_3d`** (prohíbe `"knitted skin"`, `"studio lighting"`, `"ring light"`, `"HDR"`)
- `skeleton_3d` → **`cr_skeleton_3d`** (exige Character Bible anatómico marfil + ojos caricatura)

```bash
# Modo 0 costo (estructurado determinista):
python3 training/caption_dataset.py \
  --dataset-dir /Users/alan/creativerush-datasets/styles_3d_v1/zack_d_3d \
  --style zack_d_3d \
  --mode structured

# Modo Gemini Vision (opcional, con tope duro de gasto $0.35 USD):
GEMINI_API_KEY=... python3 training/caption_dataset.py \
  --dataset-dir /Users/alan/creativerush-datasets/ugc_latam_iphone_v1 \
  --style ugc_latam \
  --mode gemini \
  --max-usd 0.35

# Auditoría estricta de captions:
python3 training/caption_dataset.py \
  --dataset-dir /Users/alan/creativerush-datasets/styles_3d_v1/zack_d_3d \
  --style zack_d_3d \
  --mode verify
```

---

## 3. Lanzar Entrenamiento LoRA en Google Colab (H100 / A100 80GB)

### Paso 1: Empaquetar el dataset (fuera de git)
```bash
cd /Users/alan/creativerush-datasets
zip -r ugc_latam_iphone_v1.zip ugc_latam_iphone_v1 -x "*.html" "*.json"
```

### Paso 2: Subir y correr en Colab H100 (auto-libera la VM al terminar con `colab stop`)
```bash
# Opción A — Sesión persistente (recomendada para subir el .zip + monitorear + descargar .safetensors):
colab new -s h3-lora --gpu H100
colab upload -s h3-lora /Users/alan/creativerush-datasets/ugc_latam_iphone_v1.zip /content/ugc_latam_iphone_v1.zip
colab exec -s h3-lora -f training/train_h3_image_lora_colab.py -- \
  --dataset /content/ugc_latam_iphone_v1.zip \
  --style ugc_latam \
  --rank 32 \
  --steps 1400 \
  --output-dir /content/outputs/ugc_latam_v1
colab download -s h3-lora /content/outputs/ugc_latam_v1/ugc_latam_h3_lora_r32_final.safetensors /Users/alan/creativerush-datasets/loras/
colab stop -s h3-lora
```

```bash
# Opción B — One-shot efímero (si el dataset ya está en Google Drive o HuggingFace):
colab run --gpu H100 training/train_h3_image_lora_colab.py -- \
  --dataset /content/drive/MyDrive/creativerush-datasets/ugc_latam_iphone_v1.zip \
  --style ugc_latam \
  --rank 32 \
  --steps 1400 \
  --output-dir /content/drive/MyDrive/creativerush-loras/ugc_latam_v1
```

### Dry-run local (0 costo GPU, verifica todo antes de rentar H100):
```bash
python3 training/train_h3_image_lora_colab.py \
  --dataset /Users/alan/creativerush-datasets/ugc_latam_iphone_v1 \
  --style ugc_latam \
  --output-dir /tmp/test_h3_plan \
  --dry-run
```

---

## 4. Integrar el LoRA entrenado en Modal `H3ImageWorker`

1. Sube `<style>_h3_lora_r32_final.safetensors` al Modal Volume `/models/loras/`:
   ```bash
   modal volume put creativerush-models \
     /Users/alan/creativerush-datasets/loras/ugc_latam_h3_lora_r32_final.safetensors \
     /loras/ugc_latam_h3_lora_r32_final.safetensors
   ```
2. En LightX2V `minimax_h3_image`, pásalo en `lora_configs: [{"path": "/models/loras/ugc_latam_h3_lora_r32_final.safetensors", "strength": 0.85}]` y antepón el trigger word (`cr_ugc_latam` / `cr_zackd_3d`) en el prompt.
