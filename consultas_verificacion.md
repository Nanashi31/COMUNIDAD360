# Consultas de verificación

Ejecutar estas consultas sólo después de activar la carga de forma intencional.

## PostgreSQL

### Nueve tablas esperadas

```sql
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_type = 'BASE TABLE'
ORDER BY table_name;
```

### Conteos cargados

```sql
SELECT 'miembro' AS objeto, COUNT(*) AS total FROM miembro
UNION ALL
SELECT 'metricas_miembro', COUNT(*) FROM metricas_miembro;
```

### Métricas sin miembro (debe devolver cero)

```sql
SELECT COUNT(*) AS metricas_huerfanas
FROM metricas_miembro mm
LEFT JOIN miembro m ON m.id_usuario = mm.id_usuario
WHERE m.id_usuario IS NULL;
```

### Privacidad geográfica (debe devolver cero)

```sql
SELECT COUNT(*) AS violaciones_privacidad
FROM miembro
WHERE consentimiento_datos = FALSE
  AND (
    id_ciudad IS NOT NULL
    OR latitud IS NOT NULL
    OR longitud IS NOT NULL
    OR zona_horaria IS NOT NULL
  );
```

### Identificadores sin consentimiento para verificar MongoDB

```sql
SELECT id_usuario
FROM miembro
WHERE consentimiento_datos = FALSE
ORDER BY id_usuario;
```

### Conteos de catálogos

```sql
SELECT 'pais' AS catalogo, COUNT(*) AS total FROM pais
UNION ALL SELECT 'estado', COUNT(*) FROM estado
UNION ALL SELECT 'ciudad', COUNT(*) FROM ciudad
UNION ALL SELECT 'interes', COUNT(*) FROM interes
UNION ALL SELECT 'plataforma', COUNT(*) FROM plataforma;
```

## MongoDB (`mongosh`)

Seleccionar primero la base indicada por `MONGODB_DB`:

```javascript
use("community360")
```

### Conteo e identificadores únicos

```javascript
db.interacciones.countDocuments({})

db.interacciones.aggregate([
  { $group: { _id: "$id_interaccion", cantidad: { $sum: 1 } } },
  { $match: { cantidad: { $gt: 1 } } },
  { $count: "identificadores_duplicados" }
])
```

La segunda consulta debe producir cero grupos.

### Índice único

```javascript
db.interacciones.getIndexes()
```

Debe aparecer `uq_id_interaccion` con `unique: true`.

### Timestamps almacenados como BSON Date

```javascript
db.interacciones.countDocuments({ timestamp: { $type: "date" } })
db.interacciones.countDocuments({ timestamp: { $not: { $type: "date" } } })
```

La segunda consulta debe devolver cero.

### Privacidad

Pegar en el arreglo únicamente los `id_usuario` devueltos por la consulta PostgreSQL anterior:

```javascript
const sinConsentimiento = ["U000000"];

db.interacciones.countDocuments({
  id_usuario: { $in: sinConsentimiento },
  ubicacion: { $exists: true }
})
```

El resultado debe ser cero. No uses el identificador de ejemplo como evidencia real.

### Referencias para una muestra

```javascript
db.interacciones.find(
  {},
  { _id: 0, id_interaccion: 1, id_usuario: 1, timestamp: 1 }
).limit(10)
```

Compara esos `id_usuario` con PostgreSQL mediante una consulta parametrizada o una lista explícita de la muestra.
