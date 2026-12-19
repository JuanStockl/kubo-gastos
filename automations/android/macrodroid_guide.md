# Captura automática en Android con MacroDroid / Tasker ($0)

Esta guía te permite enviar automáticamente las notificaciones push de tus bancos y billeteras (Mercado Pago, Galicia, Santander, BBVA, Brubank, Ualá, Naranja X, Macro, ICBC, etc.) a tu **Kubo Inbox Bridge** para que aparezcan listas para aprobar en tu bandeja de **Captura**.

---

## Opción A: MacroDroid (Gratis y muy simple)

1. Instalá **MacroDroid** desde Google Play y otorgale permiso de **Acceso a notificaciones** cuando te lo solicite.
2. Creá una nueva macro llamada `Kubo - Capturar compras`.

### Disparador (Trigger)
- Elegí **Eventos del dispositivo → Notificación → Notificación recibida**.
- **Aplicaciones seleccionadas:** marcá únicamente tus apps bancarias/billeteras (ej. *Mercado Pago*, *Galicia*, *Santander*, *BBVA*, *Brubank*, *Ualá*, *Naranja X*).
- **Contenido de texto:** *Cualquiera* (opcionalmente agregá un filtro como `compra|transferencia|pagaste|recibiste|consumo|aprobada`).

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
  "rawText": "{not_title} - {not_text}",
  "receivedAt": "{year}-{month_digit}-{dayofmonth}T{hour}:{minute}:{second}Z"
}
```

### Restricción opcional (Constraint)
- **Conectividad:** *Conectado a red* (para evitar fallos si estás sin datos; opcionalmente podés marcar "Reintentar en caso de error" en la acción HTTP).

---

## Opción B: Tasker

1. Creá un **Perfil → Evento → UI → Notification** filtrando las apps de bancos.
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

Si instalás **Kubo** como PWA en Android Chrome, aparece directamente en el menú **Compartir** del sistema gracias al `share_target` del manifest (`./?share=1`). Simplemente compartí el texto de un comprobante o SMS a Kubo y se agrega automáticamente a **Captura**.
