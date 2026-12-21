# Guía rápida: Google Apps Script Bridge ($0)

Este puente conecta **Gmail** (exclusivamente correos de aviso/comprobante de transferencia bancaria), **Android** (exclusivamente notificaciones de **Google Wallet / Billetera de Google** vía MacroDroid/Tasker) y **Google Drive** (backup cifrado AES-256-GCM) directamente con **Kubo** usando tu propia cuenta de Google. **Costo: $0**, sin servidores externos ni terceros.

## Paso 1: Crear o actualizar el proyecto en Apps Script (2 minutos)

1. Abrí [script.google.com](https://script.google.com/) con tu cuenta de Google.
2. Abrí tu proyecto `Kubo Inbox Bridge` (o creá uno nuevo con **Nuevo proyecto**).
3. Borrá el contenido de `Código.gs` y pegá todo el archivo [`inbox_bridge.gs`](./inbox_bridge.gs).
4. En la línea de `PROPERTIES.SECRET_TOKEN`, reemplazá `'CAMBIA_ESTE_TOKEN_SECRETO_LARGO'` por una clave aleatoria larga (por ejemplo `kubo_9f2a8c4e1b7d...`).
5. *(Importante si actualizás desde una versión anterior)* Abrí **Configuración del proyecto → Propiedades de la secuencia de comandos**:
   - **Eliminá cualquier propiedad heredada llamada `GMAIL_QUERY`** para evitar configuraciones antiguas.
   - Esta versión usa la nueva clave **`GMAIL_TRANSFER_QUERY`**, restringida exclusivamente a avisos de transferencia bancaria (excluyendo promociones, MercadoLibre, estados de cuenta y correos no transaccionales).

## Paso 2: Publicar o actualizar como Web App

1. Si es primera vez: hacé clic en **Implementar → Nueva implementación** → **Tipo: Aplicación web**.
   - **Ejecutar como:** `Yo`
   - **Quién tiene acceso:** `Cualquier persona` *(la seguridad la protege tu `SECRET_TOKEN` privado)*
2. Si estás actualizando una Web App ya existente: hacé clic en **Implementar → Administrar implementaciones → ícono de lápiz (Editar) → Versión: Nueva versión → Implementar** *(así conservás exactamente la misma URL `/exec` sin tocar MacroDroid ni Kubo)*.
3. Autorizá los permisos de Gmail, Sheets y Drive si Google te los solicita.
4. Copiá la **URL de la aplicación web** (termina en `/exec`).

## Paso 3: Activar el escaneo automático de transferencias en Gmail

1. En el editor de Apps Script, hacé clic en **Activadores** (ícono de reloj a la izquierda).
2. Hacé clic en **Añadir activador**:
   - **Función:** `scanGmailBankAlerts`
   - **Fuente del evento:** `Según el tiempo`
   - **Intervalo:** `Cada 10 minutos` (o cada 15 minutos).
3. Guardá. El script:
   - Filtra únicamente correos reales de **transferencia bancaria** (descartando promociones de bancos, correos de MercadoLibre, envíos, facturas/boletas, estados de cuenta y códigos OTP).
   - Deduplica **por mensaje** (`gmail:<messageId>` en la columna 7 `dedupKey`), de modo que si Gmail agrupa varios *"Aviso de Transferencia de Fondos"* en un mismo hilo, **no se pierde ninguna transferencia**.
   - Aplica la etiqueta **`Kubo/Procesado`** como referencia visual al capturar una transferencia.

## Paso 4: Filtros activos en el puente

- **Android (`push_notification`):** acepta **únicamente** notificaciones provenientes de **Google Wallet / Billetera de Google** (`com.google.android.apps.walletnfcrel`). Las notificaciones de otras apps (App Scotia / Scotiabank, Mercado Pago, Paywash, Falabella, PayPal, etc.) se ignoran devolviendo `{"ok":true,"ignored":true,"reason":"source_not_allowed"}` sin escribir en Google Sheets.
- **Notificaciones multilínea y fechas:** `parsePostBody_(e)` sanea saltos de línea literales dentro del JSON de MacroDroid, y `normalizeReceivedAt_` garantiza timestamps ISO-8601 con zero-padding (o usa `new Date().toISOString()` si se omite `receivedAt`).

## Paso 5: Conectar con Kubo PWA

1. Abrí Kubo → **Más → Captura → Conectar**.
2. Pegá tu **URL de Web App** y tu **Token secreto**.
3. Tocá **Guardar conexión** y luego **Sincronizar ahora**.

> **Privacidad:** Desde **Ajustes → Google Drive**, Kubo cifra tus datos **en el navegador con AES-256-GCM** antes de enviarlos. En Google Drive solo se almacena el archivo cifrado `kubo-backup.kubo.enc`.

## Pruebas rápidas desde el navegador

Podés comprobar que tu Web App responde abriendo:

```
TU_URL_EXEC?action=ping&token=TU_SECRET_TOKEN
```

Deberías ver: `{"ok":true,"service":"Kubo Inbox Bridge",...}`.
