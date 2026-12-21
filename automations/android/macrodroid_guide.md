# Captura automática en Android con MacroDroid / Tasker ($0)

Esta guía configura Android para enviar **exclusivamente las notificaciones de Google Wallet / Billetera de Google** (`com.google.android.apps.walletnfcrel`) a tu **Kubo Inbox Bridge**.

> **Importante:** No selecciones otras apps (ni App Scotia / Scotiabank, ni Mercado Pago, ni Paywash, ni Falabella, ni PayPal). El puente de Apps Script y Kubo rechazan automáticamente cualquier app que no sea **Google Wallet**, y las transferencias bancarias se capturan únicamente desde **Gmail**.

---

## Opción A: MacroDroid (Gratis y muy simple)

1. Instalá **MacroDroid** desde Google Play y otorgale permiso de **Acceso a notificaciones** cuando te lo solicite.
2. Creá (o editá) la macro llamada `Kubo Auto Gastos`.

### Disparador (Trigger)
- Elegí **Eventos del dispositivo → Notificación → Notificación recibida**.
- **Aplicaciones seleccionadas:** marcá **ÚNICAMENTE** **Google Wallet** / **Billetera de Google** (`com.google.android.apps.walletnfcrel`). Desmarcá cualquier otra app bancaria o billetera.
- **Contenido de texto:** dejalo en **Cualquiera** *(NO agregues filtros de palabras en español como `compra|pagaste|consumo`, porque Google Wallet suele enviar notificaciones concisas o en inglés como `Amasandería Tía Tita - CLP 1,880` o `MERPAGO*CRISERL TDA - CLP 5,720`)*.

### Acción (Action)
- Elegí **Aplicaciones web / HTTP → Solicitud HTTP (HTTP Request)**.
- **Método:** `POST`
- **URL:** Tu URL `/exec` de Google Apps Script.
- **Content-Type:** `text/plain;charset=utf-8` *(evita problemas de redirección CORS de Apps Script)*.
- **Cuerpo (Body):** pegá el contenido de [`macrodroid_webhook_payload.json`](./macrodroid_webhook_payload.json) y reemplazá `TU_SECRET_TOKEN` por tu token real:

```json
{
  "action": "push_notification",
  "token": "TU_SECRET_TOKEN",
  "sourceApp": "{not_app_name}",
  "rawText": "{not_title} - {not_text}"
}
```

> **Sobre `receivedAt` (timestamp ISO-8601):** Se recomienda **omitir `receivedAt`** en el JSON de MacroDroid para que Google Apps Script estampe automáticamente la hora exacta en formato ISO-8601 UTC con ceros a la izquierda (`YYYY-MM-DDTHH:mm:ss.sssZ`), evitando meses/días sin padding como `2026-5-7`. Si igual enviás `receivedAt`, el puente normaliza y aplica zero-padding automáticamente con fallback seguro.

### Restricción opcional (Constraint)
- **Conectividad:** *Conectado a red* (y opcionalmente activá "Reintentar en caso de error" en la acción HTTP).

---

## Opción B: Tasker

1. Creá un **Perfil → Evento → UI → Notification** filtrando **únicamente** la app **Google Wallet** (`com.google.android.apps.walletnfcrel`).
2. En la **Tarea**, agregá **Net → HTTP Request**:
   - **Method:** `POST`
   - **URL:** Tu URL `/exec` de Google Apps Script.
   - **Headers:** `Content-Type: text/plain;charset=utf-8`
   - **Body:**

```json
{
  "action": "push_notification",
  "token": "TU_SECRET_TOKEN",
  "sourceApp": "%evtprm1",
  "rawText": "%evtprm2 - %evtprm3"
}
```

---

## Opción C: Sin MacroDroid (Compartir directo a la PWA)

Si instalás **Kubo** como PWA en Android Chrome, aparece directamente en el menú **Compartir** del sistema gracias al `share_target` del manifest (`./?share=1`). Simplemente compartí el texto de un comprobante a Kubo y se agrega automáticamente a **Captura**.
