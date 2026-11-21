# COMMUNITY 360 - ETL

ETL reproducible en Node.js con TypeScript para limpiar el padrón de miembros, validar las interacciones y, sólo cuando se solicita de forma explícita, cargar PostgreSQL antes de MongoDB.

El modo predeterminado es local: no lee credenciales ni abre conexiones. La carga a Railway se activa únicamente con `--cargar` y no se ejecutó durante el desarrollo.

## Requisitos

- Node.js 20 o posterior.
- npm.
- Para el modo de carga: PostgreSQL y MongoDB accesibles desde el equipo o servicio que ejecuta el ETL.

## Instalación

Desde la raíz del proyecto:

```powershell
npm install
npm run typecheck
npm test
```

## Ejecución local

Con los nombres actuales de los archivos, basta ejecutar:

```powershell
npm run etl
```

También se pueden indicar todas las rutas. Las comillas permiten nombres con espacios o sufijos como `(2)`:

```powershell
npm run etl -- `
  --usuarios ".\Docs\comunidad_virtual_usuarios (2).csv" `
  --interacciones ".\Docs\comunidad_virtual_1000_interacciones (2).csv" `
  --salida ".\salida"
```

Argumentos disponibles:

- `--usuarios <ruta>`: CSV del padrón.
- `--interacciones <ruta>`: CSV de interacciones.
- `--salida <ruta>`: carpeta de resultados; el valor predeterminado es `output`.
- `--cargar`: activa la carga PostgreSQL -> MongoDB después de limpiar y exportar.
- `--help`: muestra la ayuda.

El comando compila TypeScript antes de ejecutar. Para correr una compilación existente se puede usar `npm start --` con los mismos argumentos.

## Archivos generados

- `usuarios_depurados.json`: miembros válidos y sus métricas. La geografía se omite cuando no existe consentimiento positivo.
- `interacciones_depuradas.json`: interacciones válidas; `timestamp` está en UTC, las etiquetas son arreglos y `longitud_texto` se recalcula.
- `cuarentena.json`: duplicados, conflictos, errores y referencias huérfanas. También se eliminan campos geográficos cuando el consentimiento es negativo o no se puede verificar.
- `resumen_etl.json`: contabilidad por fuente, motivos, correcciones y, sólo en modo de carga, resultados de ambos motores.

Las exportaciones se sobrescriben de forma determinista en cada ejecución; no se agregan filas a resultados anteriores.

## Reglas aplicadas

1. **Deduplicación.** Agrupa por `id_usuario` e `id_interaccion`. Conserva una versión de una copia exacta y guarda las copias en cuarentena. Si el contenido difiere, aísla todas las versiones. Una colisión de alias normalizado entre identificadores diferentes también aísla todas las personas implicadas.
2. **Vacíos.** Convierte marcadores controlados de ausencia en `null`; exige los campos obligatorios y permite que una reacción no tenga texto.
3. **Estandarización.** Interpreta fechas del padrón como `dd/mm/aaaa`, produce fechas ISO, requiere zona explícita en timestamps y los convierte a UTC. Homologa categorías mediante mapas cerrados y convierte `etiquetas` separadas por `|` en arreglos únicos.
4. **Validación.** No redondea decimales usados como enteros; rechaza fechas imposibles, `NaN`, infinito, booleanos desconocidos, sentimientos y coordenadas fuera de rango. También comprueba tamaños y categorías definidos por `Docs/script_usuarios.sql`.
5. **Referencias.** Acepta una interacción sólo si su `id_usuario` pertenece a un miembro que sobrevivió a todas las reglas.
6. **Privacidad.** Sólo un consentimiento positivo verificable permite geografía. Los textos con patrones de coordenadas o dirección se marcan como `requiere_revision_privacidad`; es una ayuda de revisión, no una garantía de detección perfecta.
7. **Exportación.** Escribe los cuatro JSON y contabiliza cada fila exactamente una vez como aceptada, duplicada, conflictiva o rechazada.
8. **Carga.** Resuelve catálogos, carga miembros y métricas en una transacción PostgreSQL, confirma esa transacción y después trabaja con MongoDB. No hay transacción distribuida entre los motores.

## Resultado local obtenido

Ejecución del 21 de noviembre de 2026 con los archivos incluidos en `Docs`:

| Concepto | Resultado |
|---|---:|
| Miembros recibidos / aceptados | 1,068 / 1,068 |
| Interacciones recibidas / aceptadas | 1,000 / 207 |
| Interacciones huérfanas en cuarentena | 793 |
| Duplicados exactos | 0 |
| Conflictos | 0 |
| Miembros con geografía retirada | 171 |
| Textos señalados para revisión de privacidad | 29 |

Estos valores se calculan desde los CSV; el código no contiene cantidades forzadas. Consulta siempre `output/resumen_etl.json` para la ejecución más reciente.

## Pruebas

```powershell
npm run typecheck
npm test
npm run build
```

La suite usa datos sintéticos y cubre:

- copias exactas, identificadores contradictorios y colisiones de alias;
- enteros decimales inválidos y timestamps sin zona;
- referencias huérfanas;
- eliminación de geografía en salidas válidas y en cuarentena;
- reacciones sin texto y recálculo de longitud;
- reejecución local sin acumulación de filas.

## Configurar la carga

Copiar `.env.example` como `.env` y reemplazar únicamente en el archivo local:

```dotenv
DATABASE_URL=postgresql://usuario:password@host:5432/railway
MONGODB_URI=mongodb://usuario:password@host:27017/?authSource=admin
MONGODB_DB=community360
```

No se deben incluir credenciales en capturas, commits, comandos compartidos ni el README.

### Si el ETL corre desde tu computadora

Usa las URL **públicas** o TCP Proxy que Railway muestre para cada servicio. Los nombres DNS privados de la red interna de Railway normalmente no son resolubles desde una computadora externa. Si una contraseña contiene caracteres reservados de URL, debe codificarse correctamente.

Antes de cargar, confirma que el script SQL ya se ejecutó y que las nueve tablas existen. Después ejecuta:

```powershell
npm run etl -- --cargar
```

### Si el ETL corre dentro de Railway

Configura las tres variables en el servicio que ejecuta Node.js. Usa referencias de variables de Railway hacia los servicios PostgreSQL y MongoDB, seleccionando en la interfaz los nombres reales de esos servicios; no copies un nombre privado supuesto desde este documento. El comando de ejecución puede ser:

```text
npm run etl -- --cargar
```

## Seguridad e idempotencia de la carga

- Las consultas SQL usan parámetros y no ejecutan `DROP`, `TRUNCATE` ni borrados masivos.
- Los registros existentes iguales se conservan; los diferentes se reportan como conflicto y no se sobrescriben.
- MongoDB recibe un índice único `uq_id_interaccion` sobre `id_interaccion`.
- Antes de MongoDB se vuelven a verificar en PostgreSQL las referencias y el consentimiento vigente.
- Si MongoDB ya contiene geografía de una persona sin consentimiento vigente, la carga se bloquea y exige una acción explícita. El ETL no borra esos datos automáticamente.
- Si PostgreSQL quedó confirmado y MongoDB falla, `resumen_etl.json` indica una carga parcial y que el reintento idempotente de MongoDB sigue pendiente.

Las consultas manuales están en `consultas_verificacion.md`.

## Capturas recomendadas para la fase 2

La guía pide evidencia legible de ejecución, archivos depurados, conteos en la nube y privacidad. Toma las capturas después de realizar la carga autorizada:

1. Terminal con `npm test` mostrando una suite aprobada.
2. Terminal con `npm run etl` mostrando los conteos locales y la ruta del resumen.
3. Carpeta de salida con los cuatro JSON y una vista de `resumen_etl.json`.
4. Terminal de la carga explícita mostrando estado `completa`, sin incluir URL ni credenciales.
5. PostgreSQL: listado de las nueve tablas y conteos de `miembro` y `metricas_miembro`.
6. PostgreSQL: consulta de privacidad con resultado `0` para geografías conservadas sin consentimiento.
7. MongoDB: nombre de la colección, conteo de documentos e índice único `uq_id_interaccion`.
8. MongoDB: consulta que demuestre que `timestamp` es BSON Date.
9. MongoDB: consulta de ausencia de `ubicacion` para los identificadores sin consentimiento obtenidos de PostgreSQL.
10. Segunda ejecución de carga mostrando registros existentes, cero duplicación y conteos finales sin cambio.

Recorta las capturas para ocultar contraseñas, cadenas de conexión, tokens y datos personales innecesarios.

## Pendiente

- Autorizar y ejecutar la carga real en Railway.
- Resolver cualquier conflicto o geografía histórica que la verificación reporte.
- Tomar las capturas de nube y redactar con palabras propias el documento PDF final conforme a APA 7.
