# Cuentas: guía del proyecto

Resumen de cómo está hecha la app, cómo se trabaja en ella y lo que está acordado con el dueño. Lo lee cualquier sesión de Claude al empezar (en local o en la nube), y sirve también al dueño como referencia.

> El repositorio es **público**. No escribas aquí, ni en ningún archivo que se suba, correos, contraseñas, claves, importes personales ni datos de movimientos reales.

## Qué es

Gestor de gastos personal: ingresos, gastos fijos y variables, y cuentas bancarias, sincronizado entre el móvil y el ordenador. Interfaz en español, oscura por defecto. El dueño vive en Suiza y cobra en CHF.

- Web publicada: https://guillermojmn.github.io/app-finance/
- Repo: `guillermojmn/app-finance`, rama `master`

## Tecnología

- React 18 + Vite 5, instalable como app (PWA, `vite-plugin-pwa`). `base: './'` en `vite.config.js`.
- Supabase: login con correo y contraseña, y base de datos Postgres con RLS.
- Iconos: `lucide-react`. No hay librería de estilos: todo son estilos en línea.

```
src/
  App.jsx               sesión, navegación, carga de datos y todas las llamadas a Supabase
  supabaseClient.js     cliente + runQuery() (reintenta ante sesión caducada o error de red)
  lib/theme.js          paletas, fuentes, fmt(), fmtDate(), monthName(), categorías sugeridas
  lib/exchangeRates.js  tipos de cambio (BCE vía frankfurter.dev)
  components/
    Resumen.jsx         pestaña Resumen
    Diario.jsx          pestaña Diario (lista y alta de movimientos)
    Cuentas.jsx         pestaña Cuentas
    QuickAdd.jsx        formulario rápido (?quick=1)
    Login.jsx
    ui.jsx              Eyebrow, Stamp, TextField, SelectField, IconBtn, TabButton, RatesNote
supabase-schema.sql     esquema completo; se mantiene al día con cada cambio de la base de datos
```

## Cómo se trabaja (acordado con el dueño)

1. Hacer el cambio.
2. Comprobar que compila: `npm install` (si hace falta) y `npm run build`. Sin `.env` también compila, que es lo que importa para comprobarlo.
3. **Commit y push a `master` sin preguntar**, salvo que el dueño haya pedido ver el cambio antes. El push publica la web automáticamente (`.github/workflows/deploy.yml`: build con los secretos `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` y despliegue a GitHub Pages). Cada push va directo a producción.
4. Mensajes de commit en español, describiendo qué cambia para el usuario.
5. Nunca subir `.env`, `.claude/` ni scripts con datos personales.

Si el dueño pide ideas o diseños, primero se le enseñan (maqueta o `npm run dev`) y solo se sube cuando dice que le gusta.

## Base de datos (Supabase)

Tablas (ver `supabase-schema.sql`):

- `accounts`: `id, user_id, name, type, balance, currency, position, created_at`
  - `position` es el orden elegido con las flechas de la pestaña Cuentas. Las cuentas sin `position` van al final, por `created_at`.
- `transactions`: `id, user_id, date, description, category, type, amount, currency, account_id, created_at`
  - `type` ∈ `income` | `fixed` | `variable`
  - `currency` ∈ `CHF` | `EUR` | `USD`
  - `amount` puede ser negativo (por ejemplo, un mes de trading con pérdidas, que va como `income` negativo).

RLS: cada usuario solo lee y escribe sus filas (`auth.uid() = user_id`). En el proyecto de Supabase hay varios usuarios registrados, así que **nunca supongas que solo hay uno**.

**Acceso de Claude:** el dueño ha conectado el conector de Supabase de claude.ai, que entra como administrador y **se salta la RLS**. En la cuenta hay más de un proyecto: el de esta app es el que tiene las tablas `accounts` y `transactions`. Compruébalo antes de tocar nada. Reglas acordadas:
- **Añadir columnas o tablas nuevas:** Claude lo hace directamente y avisa al dueño.
- **Borrar, modificar o importar movimientos** (o cualquier otro dato): primero se le enseña al dueño qué va a cambiar y se espera su visto bueno.
- **Nunca tocar datos de otros usuarios.** Toda consulta sobre datos filtra por el `user_id` del dueño.

**Cambios de esquema:** el push no toca Supabase. Si una función necesita una columna o tabla nueva:
1. Añadirla a `supabase-schema.sql` con `add column if not exists` o `create table if not exists`.
2. Aplicarla con el conector (`apply_migration`) antes de subir el código, y avisar al dueño. Las tablas nuevas llevan RLS como las demás. Si el conector no está disponible en la sesión, darle la línea SQL exacta para pegar en *Supabase → SQL Editor → New query → Run*.
3. Escribir el código para que no se rompa mientras la columna no exista. Por ejemplo, no ordenar por ella en la consulta y no enviarla al insertar.

## Detalles del código que conviene saber

- **Tema claro/oscuro:** `applyTheme()` modifica el objeto `C` en cada render. No guardes colores de `C` en constantes a nivel de módulo, porque se quedarían con el tema anterior. Usa funciones, como `cardStyle()` en Resumen.jsx.
- **Fuentes:** Space Grotesk para títulos (`HEADING_FONT`), IBM Plex Sans para texto e IBM Plex Mono para cifras. Formato de números `de-CH` (1'234.56).
- **Fechas:** se guardan como `YYYY-MM-DD`. Se muestran con `fmtDate()` como "4 nov 2026", con el día antes del mes, y `monthName()` da el nombre del mes en español.
- **Divisas:** `useExchangeRates()` pide los tipos del BCE (`api.frankfurter.dev`), los guarda 6 h en localStorage y, si falla, usa los últimos guardados avisando con `RatesNote` (por ejemplo "tipos del 29 dic (sin conexión)"). `convert(amount, from, to)` convierte siempre con el tipo actual, también los movimientos antiguos.
- **Saldos de cuentas:** los ajusta la app (`txEffect` y `applyBalanceAdjustments` en App.jsx) al crear, editar o borrar un movimiento con cuenta. Lo que entra por otras vías (el atajo de iPhone o un SQL) **no** cambia saldos.
- **Tiempo real:** App.jsx escucha `postgres_changes` en `transactions`, así que lo que llega del atajo aparece solo.
- **Resumen:** balance destacado con % de ahorro y barra de reparto, patrimonio al lado, ingresos/fijos/variables comparados con el mes anterior (se ocultan si ese mes no tiene movimientos) y una lista única de categorías con % sobre el total gastado, que se puede desplegar.
- **Categorías:** las sugeridas están en `theme.js` (`FIXED_SUGGESTIONS`, `VARIABLE_SUGGESTIONS`, `INCOME_SUGGESTIONS`). Diario añade las que se hayan usado, pero hoy solo las del mes que se está viendo (ver pendientes).

## Atajo de iPhone

El dueño tiene un atajo en la app Atajos que pide descripción, divisa e importe y lo inserta directamente en `transactions` con una petición a la API REST de Supabase ("Obtener contenido de URL"). No elige cuenta ni categoría. El atajo vive en el iPhone y no está en este repo. Para ayudar a modificarlo, pide capturas de sus acciones con las claves tapadas.

Pendiente: añadirle una acción "Lista" y "Elegir de la lista" con las categorías, y un campo `category` en el cuerpo JSON. Las categorías tienen que escribirse igual que en la app (mayúsculas y tildes), o el Resumen las contará como categorías distintas.

## Importar meses antiguos (desde papel o Excel)

El dueño está metiendo su histórico mes a mes. Julio de 2026 ya está importado. Proceso:

1. Recibir la hoja o las fotos del mes y transcribirla a una tabla (fecha, descripción, tipo, categoría, importe) para que el dueño la revise.
2. Preguntar solo lo que no esté claro. Comprobar que los totales cuadran con su hoja y explicar las diferencias.
3. Generar un script SQL **fuera del repo** (tiene datos personales). Con el visto bueno del dueño a la tabla, Claude lo ejecuta con el conector; si no está disponible, lo ejecuta el dueño en el SQL Editor:
   - bloque `do $$ ... $$` que busca el `user_id` por el correo de login (`auth.users.email`). **Pregúntale el correo al dueño; no lo escribas en el repo**;
   - si el mes ya tiene movimientos de ese usuario, se para sin insertar nada (evita duplicados);
   - al final, una consulta de comprobación con los totales por tipo.

Reglas acordadas:
- **Todo en CHF**, aunque la hoja lo apunte en euros (en sus hojas los importes del día a día son francos).
- **Sin `account_id`**, para no tocar los saldos actuales.
- **Trading:** el resultado del mes va como `income`, categoría `Trading`, negativo si hay pérdidas. Las cuentas de fondeo (prop firms) van como gasto `variable`, categoría `Trading`.
- **Transferencias a Wise:** no son gasto y no se meten.
- **Fijos apuntados sin importe:** ese mes no se pagaron y no se meten.
- **Fechas:** el sueldo, el día 24 (salvo que se diga otra cosa); los fijos, el día 1; los variables, su día real.
- **Desglose:** cada línea del día se separa en gastos sueltos con su categoría. Categorías extra en uso: Trading, Educación, Tabaco, Cuidado personal. Apuestas (Winamax) van en Ocio.
- Las tablas de sueldo bruto/neto y los saldos sueltos de la hoja no son movimientos.

## Pendientes e ideas (propuestas, sin hacer)

1. **Fecha de hoy en UTC:** `todayISO()` usa `toISOString()`, así que entre las 00:00 y la 01:00 (las 02:00 en verano) en Suiza guarda el día anterior. Hay que usar la fecha local.
2. **Categorías por mes:** el desplegable de Diario solo ofrece las categorías usadas en el mes visible. Debería ofrecer todas las usadas alguna vez.
3. **Formulario rápido sin categoría:** QuickAdd pone "Otros" si la descripción no coincide con un gasto anterior. Falta añadirle un selector de categoría.
4. Vista anual: ahorro mes a mes, evolución por categoría y trading acumulado.
5. Botón para exportar a CSV (copia de seguridad, y para que Claude pueda revisar los datos sin credenciales).
6. Convertir cada movimiento con el tipo de cambio de su fecha (frankfurter tiene histórico).
7. Presupuesto por categoría (necesita una tabla nueva).
8. En Supabase (lo hace el dueño): desactivar el registro de usuarios nuevos si la app es solo para él.

## Historial de cambios importantes

- Fechas mostradas como "4 nov 2026".
- Rediseño del Resumen (balance destacado, comparación con el mes anterior, lista única de categorías).
- Cuentas reordenables (columna `position`) y fecha de los tipos de cambio visible, sin caer a 1:1 si no hay conexión.
