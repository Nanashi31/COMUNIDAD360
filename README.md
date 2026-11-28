# COMMUNITY 360

Sistema en Node.js con TypeScript. Incluye el ETL reproducible de la fase 2, la autenticación de la fase 3, la API REST de la fase 4, las notificaciones WebSocket de la fase 5 y el dashboard analítico de la fase 6.

El modo predeterminado es local: no lee credenciales ni abre conexiones. La carga a Railway se activa únicamente con `--cargar` y no se ejecutó durante el desarrollo.

## Requisitos

- Node.js 20 o posterior.
- npm.
- PostgreSQL accesible para la autenticación.
- Para el modo de carga del ETL: PostgreSQL y MongoDB accesibles desde el equipo o servicio que lo ejecuta.

## Instalación

Desde la raíz del proyecto:

```powershell
npm install
npm run typecheck
npm test
```

## Fase 3: autenticación

La implementación utiliza las tablas `cuenta_acceso`, `rol` y `sesion_autenticacion` en PostgreSQL. Las contraseñas se derivan con `scrypt` y una sal aleatoria; el navegador sólo recibe un token aleatorio en una cookie `HttpOnly` con `SameSite=Strict`. En la base se conserva únicamente el hash SHA-256 del token de sesión.

### 1. Configurar el entorno

Copia `.env.example` como `.env` y configura, como mínimo:

```dotenv
DATABASE_URL=postgresql://usuario:password@host-publico:5432/railway
PORT=3000
AUTH_SESSION_TTL_HOURS=8
AUTH_COOKIE_SECURE=false
```

En producción con HTTPS establece `AUTH_COOKIE_SECURE=true`. La URL de PostgreSQL nunca se entrega al frontend.

### 2. Crear las tablas de autenticación

La migración es aditiva e idempotente; no elimina datos existentes:

```powershell
npm run auth:migrate
```

El SQL auditable está en `docs/fase3_autenticacion.sql`.

### 3. Crear la cuenta inicial

Agrega temporalmente a `.env` una contraseña única de 14 caracteres o más:

```dotenv
AUTH_INITIAL_USERNAME=admin
AUTH_INITIAL_PASSWORD=una-frase-larga-unica-y-segura
AUTH_INITIAL_ROLE=administrador
```

Después ejecuta:

```powershell
npm run auth:create-user
```

Retira `AUTH_INITIAL_PASSWORD` de `.env` al terminar. El comando no actualiza ni sobrescribe una cuenta existente.

### 4. Iniciar el sistema

```powershell
npm run server
```

Abre `http://localhost:3000`. Para desarrollo con recompilación automática puede utilizarse `npm run dev`.

Rutas implementadas:

- `GET /login`: pantalla pública de inicio de sesión.
- `GET /dashboard`: ruta privada; redirige al login sin una sesión válida.
- `POST /api/auth/login`: acepta el usuario o correo institucional, valida las credenciales en PostgreSQL y crea la sesión.
- `GET /api/auth/session`: endpoint REST privado para consultar la sesión actual.
- `POST /api/auth/logout`: revoca la sesión en PostgreSQL y elimina la cookie.
- `GET /api/dashboard/resumen`: endpoint REST privado con indicadores obtenidos de las tablas de la fase 2.
- `GET|POST /api/miembros` y `GET|PUT|DELETE /api/miembros/{id_usuario}`: consulta, alta, edición y desactivación administrativa.
- `GET /api/metricas` y `PUT /api/metricas/{id_usuario}`: consulta paginada y actualización de métricas.
- `GET /api/catalogos`: opciones vigentes de plataformas, intereses y países para los formularios.

El login limita intentos por dirección IP, responde con mensajes genéricos para no revelar cuentas y aplica encabezados CSP, `frame-ancestors`, `nosniff` y política de permisos restrictiva.

## Fase 4: API REST

La API usa la misma sesión privada de la fase 3 y administra la colección `interacciones` de MongoDB. Al iniciar el servidor verifica el índice único por identificador y crea índices para las consultas históricas por fecha y usuario.

Rutas implementadas:

- `GET /api/interacciones`: historial paginado, ordenado de forma descendente por fecha. Acepta `limit` (1 a 100), `offset`, `id_usuario`, `tipo`, `tema`, `desde` y `hasta`.
- `GET /api/interacciones/{id_interaccion}`: consulta un registro por su identificador.
- `POST /api/interacciones`: crea un registro y responde `201` con el encabezado `Location`.
- `PUT /api/interacciones/{id_interaccion}`: reemplaza por completo un registro existente.
- `DELETE /api/interacciones/{id_interaccion}`: elimina un registro y responde `204` sin cuerpo.

Las operaciones rechazan JSON o parámetros inválidos (`400`), sesiones ausentes (`401`), registros inexistentes (`404`), identificadores duplicados (`409`) y referencias o ubicaciones no autorizadas (`422`). `longitud_texto` se calcula en el servidor y la ubicación sólo se guarda cuando PostgreSQL confirma el consentimiento vigente del miembro.

El contrato OpenAPI está en `postman/specs/community360-openapi.yaml`. La colección generada y sus aserciones están en `postman/collections/COMMUNITY 360 API`.

Para ejecutar el contrato sin tocar las bases de datos ni las credenciales reales, abre dos terminales. En la primera:

```powershell
npm run api:test-server
```

En la segunda:

```powershell
npm run api:contract
```

El servidor aislado usa memoria, el puerto `3010` y credenciales sintéticas incluidas únicamente para esta prueba local. La suite normal también verifica autenticación, CRUD, paginación, conflictos, referencias y privacidad:

```powershell
npm run typecheck
npm test
npm run build
```

## Fase 5: WebSockets

El servidor expone `ws://localhost:3000/ws/interacciones` (o `wss://` bajo HTTPS). El upgrade reutiliza la cookie `HttpOnly` de la fase 3, rechaza sesiones inválidas con HTTP `401` y, cuando el navegador envía `Origin`, exige que coincida con el host solicitado.

Después de confirmar cada mutación en MongoDB, el servidor publica uno de estos mensajes JSON:

- `interaccion.creada`: contiene la interacción nueva completa.
- `interaccion.actualizada`: contiene la versión confirmada después del reemplazo.
- `interaccion.eliminada`: contiene la última versión eliminada, lo que permitirá descontarla correctamente en los indicadores de la fase 6.

Todos incluyen `occurredAt` en formato ISO 8601 y `data` con la interacción. Al abrirse la conexión se recibe `conexion.lista`. El cliente puede enviar `{"type":"ping"}` y obtiene `pong`; cualquier otro mensaje de aplicación se cierra con código `1008`, porque las altas, modificaciones y eliminaciones deben ejecutarse únicamente mediante REST/Postman.

El dashboard muestra el estado de conexión, se reconecta automáticamente y ofrece formularios de mutación únicamente al rol administrador. El contrato está en `postman/specs/community360-asyncapi.yaml` y la colección incluye `Tiempo real/Interacciones en tiempo real`.

El panel administrativo escucha además `miembro.creado`, `miembro.actualizado`,
`miembro.desactivado` y `metricas.actualizadas`. Las operaciones de escritura
requieren el rol `administrador`; otros roles autenticados conservan acceso de
consulta.

### Demostración local sin bases reales

Inicia el servidor aislado:

```powershell
npm run api:test-server
```

En Postman selecciona el entorno `COMMUNITY 360 local aislado`, ejecuta primero `Autenticacion/Iniciar sesion`, conecta la solicitud WebSocket `Tiempo real/Interacciones en tiempo real` y después ejecuta las solicitudes REST de crear, reemplazar y eliminar. Cada petición debe producir inmediatamente su evento en el canal abierto.

Las pruebas automatizadas verifican autenticación del upgrade, comunicación bidireccional y los tres eventos:

```powershell
npm test
```

## Fase 6: dashboard analítico

El dashboard combina dos fuentes reales protegidas:

- PostgreSQL aporta el padrón, miembros activos y miembros en riesgo mediante `GET /api/dashboard/resumen`.
- MongoDB aporta `GET /api/dashboard/analitica`, que calcula indicadores y series sobre la colección completa de interacciones.

No existen cantidades estáticas en el frontend de producción. La respuesta analítica contiene:

- `interactions`: N, número total de documentos.
- `members`: cardinalidad del conjunto de `id_usuario`.
- `reactions`: suma de `reacciones_recibidas`.
- `averageSentiment`: suma de `sentimiento` dividida entre N, o `null` cuando N = 0.
- distribución por tipo;
- distribución de sentimiento: negativo ≤ -0.2, neutral entre -0.2 y 0.2, positivo ≥ 0.2;
- mapa de calor de 7 días por 4 bloques UTC de seis horas;
- serie diaria de los 14 días anteriores al dato más reciente.

La interfaz representa estos datos mediante tarjetas, barras, dona, línea temporal y mapa de calor, todos construidos con HTML, CSS y SVG accesible. No depende de servicios de gráficas externos. Al recibir `interaccion.creada`, `interaccion.actualizada` o `interaccion.eliminada`, vuelve a consultar la analítica y redibuja todo sin recargar la página; así las modificaciones y eliminaciones quedan reflejadas en las fórmulas.

La vista actual organiza el panel en Resumen, Miembros, Métricas e Interacciones.
Incluye filtros, paginación del lado del servidor, formularios validados y tablas
adaptables. La desactivación de un miembro cambia su estado a `inactivo`; no
elimina relaciones ni ejecuta cascadas.

### Evidencia recomendada

1. Dashboard recién cargado mostrando indicadores, las cuatro visualizaciones y el estado WebSocket conectado.
2. Postman con `GET /api/dashboard/analitica` y su respuesta HTTP `200`.
3. Postman creando una interacción y, en la misma toma o secuencia, el evento `interaccion.creada` y el cambio de indicadores.
4. Postman reemplazando la interacción y el evento `interaccion.actualizada`.
5. Postman eliminándola y el evento `interaccion.eliminada`, verificando que los valores regresan al estado anterior.
6. Consola con `npm test`, `npm run typecheck`, `npm run build` y `npm run api:contract` aprobados.

## Fase 2: ETL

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

El comando compila TypeScript antes de ejecutar. Para correr una compilación existente se puede usar `node dist/cli.js` con los mismos argumentos.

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
- Aplicar `docs/fase3_autenticacion.sql` en la base cloud y crear la primera cuenta autorizada.
- Publicar el servidor con HTTPS y activar `AUTH_COOKIE_SECURE=true`.
- Tomar las capturas de nube y redactar con palabras propias el documento PDF final conforme a APA 7.
