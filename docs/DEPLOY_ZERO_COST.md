# Despliegue $0 e instalación como PWA

Kubo es 100% estático (HTML + CSS + ES Modules nativos, sin build step ni backend). Podés publicarlo gratis con HTTPS automático en **GitHub Pages** o **Cloudflare Pages** en menos de 5 minutos.

> **Importante:** Las PWA (Service Worker, Share Target, Web Crypto `AES-256-GCM`) requieren **HTTPS** en producción (o `http://127.0.0.1` en local).

---

## Opción 1: GitHub Pages ($0)

1. Creá un repositorio nuevo en GitHub (puede ser público o privado si tu plan lo permite; GitHub Pages es gratis en repositorios públicos).
2. Subí todos los archivos del proyecto a la rama `main`:
   ```powershell
   git init
   git add .
   git commit -m "Kubo initial release"
   git branch -M main
   git remote add origin https://github.com/TU_USUARIO/kubo-gastos.git
   git push -u origin main
   ```
3. En GitHub, entrá a **Settings → Pages**.
4. En **Source**, elegí **Deploy from a branch** → rama `main` → carpeta `/ (root)` → **Save**.
5. En ~1 minuto tu app estará disponible en:
   `https://TU_USUARIO.github.io/kubo-gastos/`

---

## Opción 2: Cloudflare Pages ($0, rápido y privado incluso en repo privado)

1. Creá una cuenta gratuita en [dash.cloudflare.com](https://dash.cloudflare.com/).
2. Ir a **Workers & Pages → Create → Pages → Connect to Git**.
3. Seleccioná tu repositorio (funciona también con repositorios **privados**).
4. Configuración de build:
   - **Framework preset:** `None`
   - **Build command:** *(dejar vacío)*
   - **Build output directory:** `/` *(o `.`)*
5. Hacé clic en **Save and Deploy**. Tendrás una URL HTTPS global gratis (`*.pages.dev`).

---

## Instalación como PWA en el celular

### Android (Chrome)
1. Abrí tu URL HTTPS de Kubo en Chrome.
2. Tocá el menú **`⋮`** → **Instalar aplicación** (o **Agregar a la pantalla principal**).
3. Kubo aparecerá como app independiente sin barra de direcciones, funcionando **offline** y habilitado como destino de **Compartir** para capturar comprobantes.

### iPhone / iPad (Safari)
1. Abrí tu URL HTTPS en **Safari**.
2. Tocá el botón **Compartir** (cuadrado con flecha hacia arriba).
3. Elegí **Agregar a inicio** → **Agregar**.

---

## Uso en local (Windows PowerShell)

```powershell
python scripts/dev_server.py --port 8000
```

Luego abrí `http://127.0.0.1:8000`.
