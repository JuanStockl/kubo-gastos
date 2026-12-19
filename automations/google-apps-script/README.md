# Guía rápida: Google Apps Script Bridge ($0)

Este puente conecta **Gmail** (alertas de compras y transferencias), **Android** (MacroDroid/Tasker) y **Google Drive** (backup cifrado AES-256-GCM) directamente con **Kubo** usando tu propia cuenta de Google. **Costo: $0**, sin servidores externos ni terceros.

## Paso 1: Crear el proyecto en Apps Script (2 minutos)

1. Abrí [script.google.com](https://script.google.com/) con tu cuenta de Google.
2. Hacé clic en **Nuevo proyecto** y ponele el nombre `Kubo Inbox Bridge`.
3. Borrá el contenido de `Código.gs` y pegá todo el archivo [`inbox_bridge.gs`](./inbox_bridge.gs).
4. En la línea de `PROPERTIES.SECRET_TOKEN`, reemplazá `'CAMBIA_ESTE_TOKEN_SECRETO_LARGO'` por una clave aleatoria larga (por ejemplo `kubo_9f2a8c4e1b7d...`).
5. *(Opcional)* También podés guardar `SECRET_TOKEN` y `GMAIL_QUERY` desde **Configuración del proyecto → Propiedades de la secuencia de comandos**.

## Paso 2: Publicar como Web App

1. Hacé clic en **Implementar → Nueva implementación**.
2. En **Tipo**, elegí **Aplicación web**.
3. Configurá:
   - **Ejecutar como:** `Yo`
   - **Quién tiene acceso:** `Cualquier persona` *(la seguridad la protege tu `SECRET_TOKEN` privado)*
4. Hacé clic en **Implementar**, autorizá los permisos de Gmail, Sheets y Drive cuando Google te los pida (si aparece "App no verificada", hacé clic en *Configuración avanzada → Ir a Kubo Inbox Bridge*).
5. Copiá la **URL de la aplicación web** (termina en `/exec`).

## Paso 3: Activar el escaneo automático de Gmail

1. En el editor de Apps Script, hacé clic en **Activadores** (ícono de reloj a la izquierda).
2. Hacé clic en **Añadir activador**:
   - **Función:** `scanGmailBankAlerts`
   - **Fuente del evento:** `Según el tiempo`
   - **Intervalo:** `Cada 15 minutos` (o cada 10 minutos).
3. Guardá. Cada alerta bancaria coincidente se guarda en la hoja privada **`KuboInbox`** de tu Drive y recibe la etiqueta **`Kubo/Procesado`** para no duplicarse nunca.

## Paso 4: Conectar con Kubo PWA

1. Abrí Kubo → **Más → Captura → Conectar Android / Gmail**.
2. Pegá tu **URL de Web App** y tu **Token secreto**.
3. Tocá **Guardar conexión** y luego **Sincronizar ahora**.

> **Privacidad:** Desde **Ajustes → Google Drive**, Kubo cifra tus datos **en el navegador con AES-256-GCM** antes de enviarlos. En Google Drive solo se almacena el archivo cifrado `kubo-backup.kubo.enc`.

## Pruebas rápidas desde el navegador

Podés comprobar que tu Web App responde abriendo:

```
TU_URL_EXEC?action=ping&token=TU_SECRET_TOKEN
```

Deberías ver: `{"ok":true,"service":"Kubo Inbox Bridge",...}`.
