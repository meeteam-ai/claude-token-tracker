# Claude Token Tracker

Dashboard en tiempo real para rastrear el consumo de tokens, costos y estado del contexto de tus sesiones de Claude Code.

---

## Qué hace

Claude Code guarda un log detallado de cada sesión en `~/.claude/projects/`. Este tracker lee esos archivos, extrae los datos de uso de tokens y los presenta en un dashboard web que se actualiza automáticamente cada vez que Claude responde.

**Métricas que captura:**

| Categoría | Métricas |
|---|---|
| **Costos** | Costo total acumulado, costo de hoy, costo por sesión y proyecto |
| **Tokens** | Entrada, salida, cache read, cache write, total por día |
| **Cache** | % de tokens servidos desde caché (ahorro real de costo) |
| **Contexto** | Tamaño actual del contexto, % del límite de 200K usado, crecimiento turno a turno |
| **Compactaciones** | Cuántas veces se llenó el contexto, % de llenado al compactar, duración, si fue auto o manual |
| **Sesiones** | Historial completo de sesiones con título, proyecto, rama git, modelo usado |
| **Web** | Búsquedas web y fetches realizados por Claude |

---

## Cómo funciona internamente

```
Claude responde
    │
    ▼
~/.claude/projects/[proyecto]/[sesion].jsonl   ← Claude Code escribe aquí
    │
    ▼
chokidar detecta el cambio de archivo
    │
    ▼
parser.ts lee solo los bytes nuevos (desde el offset guardado)
    │
    ├─ type: "assistant"        → extrae tokens, modelo, contexto, costo
    ├─ type: "system/compact"   → extrae preTokens, postTokens, trigger, duración
    └─ type: "ai-title"         → extrae título de la sesión
    │
    ▼
db.ts guarda en JSON (messages.json, compactions.json, sessions.json)
    │
    ▼
server.ts hace broadcast por Server-Sent Events (SSE)
    │
    ▼
Dashboard actualiza en pantalla (< 1 segundo de latencia)
```

**Por qué SSE y no WebSockets:** SSE es unidireccional (servidor → cliente), más simple y suficiente para este caso. El browser abre una conexión HTTP que nunca se cierra y el servidor empuja datos cuando hay cambios.

**Por qué JSON y no SQLite:** Para evitar dependencias nativas que fallan en versiones recientes de Node. Los archivos JSON se cargan en memoria al iniciar y se escriben atómicamente en disco.

---

## Requisitos

- **Docker** y **Docker Compose** (recomendado)
- O bien **Node.js 18+** y **pnpm** para correr sin Docker

---

## Instalación y uso

### Opción A — Docker (recomendado)

```bash
# 1. Clonar o descargar la carpeta del proyecto
cd claude-token-tracker

# 2. Levantar
docker compose up --build -d

# 3. Abrir el dashboard
open http://localhost:3000

# 4. Detener
docker compose down
```

Docker monta `~/.claude` como volumen de solo lectura — nunca escribe ni modifica tus datos de Claude Code.

### Opción B — Sin Docker

```bash
cd claude-token-tracker

# Instalar dependencias
pnpm install

# Compilar TypeScript
pnpm run build

# Correr (apuntando a tu carpeta de Claude Code)
CLAUDE_DIR=~/.claude DATA_DIR=./data node dist/server.js
```

---

## Estructura de archivos

```
claude-token-tracker/
├── src/
│   ├── server.ts      # Express + SSE + watcher
│   ├── parser.ts      # Lee y parsea los JSONL de Claude Code
│   ├── db.ts          # Almacenamiento en memoria + JSON, queries
│   └── pricing.ts     # Precios por modelo (USD por millón de tokens)
├── public/
│   └── index.html     # Dashboard con 4 tabs
├── data/              # Generado en tiempo de ejecución (no commitear)
│   ├── messages.json
│   ├── compactions.json
│   ├── sessions.json
│   └── processed.json
├── Dockerfile
├── docker-compose.yml
├── package.json
└── tsconfig.json
```

---

## El dashboard — guía de tabs

### Tab: Resumen

Vista general de todo tu historial.

- **Costos** — total acumulado, costo de hoy, total de mensajes y sesiones, web searches
- **Tokens** — entrada, salida, cache read, cache write, % de cache savings
- **Contexto** — total de compactaciones, % promedio de llenado al compactar
- **Gráficas** — tokens por día (apilados: entrada + salida + cache), costo USD por día, compactaciones por día
- **Top proyectos** — ranking con tokens y costo total
- **Por modelo** — desglose de uso entre Sonnet, Opus, Haiku

### Tab: Sesión Activa

Muestra la sesión más reciente en tiempo real.

- **Gauge semicircular** — % del contexto de 200K consumido. Color: verde → azul → amarillo → rojo
- **Estadísticas de la sesión** — contexto actual, máximo alcanzado, tokens de entrada/salida/cache, número de compactaciones
- **Historial de compactaciones** — lista de cada compactación ocurrida en la sesión, con % de llenado y tipo (auto/manual)
- **Gráfica de crecimiento** — curva del tamaño del contexto turno a turno (últimos 60 turnos) con línea del límite en 200K

### Tab: Compactaciones

Tabla completa de todas las compactaciones históricas.

Una compactación ocurre cuando el contexto se acerca al límite de 200K tokens. Claude Code comprime automáticamente el historial de la conversación para poder continuar. Esto toma entre 1 y 3 minutos.

Columnas: fecha/hora, proyecto, tokens antes (pre), tokens después (post), % de llenado con barra visual, duración, tipo (auto/manual).

### Tab: Sesiones

Ranking de todas las sesiones ordenadas por actividad reciente.

Columnas: título de la sesión, proyecto, mensajes, contexto máximo alcanzado, compactaciones, % de cache hit, costo, última actividad.

---

## Precios configurados

Los costos se calculan con precios de Anthropic en USD por millón de tokens:

| Modelo | Entrada | Salida | Cache write | Cache read |
|---|---|---|---|---|
| claude-sonnet-4-6 | $3.00 | $15.00 | $3.75 | $0.30 |
| claude-opus-4-7 | $15.00 | $75.00 | $18.75 | $1.50 |
| claude-haiku-4-5 | $0.80 | $4.00 | $1.00 | $0.08 |

Para actualizar los precios edita `src/pricing.ts`.

---

## Persistencia de datos

Los datos se guardan en un volumen Docker (`token_data`) en `/data`. Al hacer `docker compose down` los datos persisten. Solo se pierden si haces `docker compose down -v`.

Para exportar los datos brutos:

```bash
docker cp claude-token-tracker-tracker-1:/data ./backup
```

---

## Notas

- El tracker solo **lee** tus logs de Claude Code, nunca los modifica.
- El scan inicial al arrancar procesa todos los JSONL existentes desde el byte 0.
- Los archivos ya procesados se recuerdan por tamaño de archivo (offset), por lo que reinicios son instantáneos.
- La ventana de contexto asumida es 200K tokens para todos los modelos (límite actual de Claude).
