# LibreQR

Herramienta de software libre para crear, gestionar y medir códigos QR, de forma
individual o agrupados en campañas. Consulta la documentación técnica completa en
`LibreQRDocuDisenyoTecnico.pdf`.

> [!IMPORTANT]
> Esta carpeta `doc/` es el registro del proyecto. **Cada acción o hito realizado debe
> documentarse** en el historial del final de este archivo. Además, el plan de trabajo
> vivo se mantiene en [`PLAN.md`](./PLAN.md) para que cualquier sesión futura continúe
> con los mismos objetivos y criterios.

## Stack técnico

| Componente    | Tecnología                          |
| ------------- | ----------------------------------- |
| Frontend      | Angular                             |
| Backend       | Spring Boot (Java 21)               |
| Base de datos | MongoDB                             |
| Almacenamiento| MinIO (imágenes de QR)              |
| Despliegue    | Docker Compose                      |

## Convenciones de backend (Spring Boot)

Estructura de paquetes bajo `com.libreqr`:

```
com.libreqr
├── config       # @Configuration, propiedades tipadas, init idempotente de MongoDB
├── controller   # Endpoints REST (QRs, campañas, métricas, auth, redirección)
├── service      # Lógica de negocio, permisos, métricas, escaneo
├── repository   # Spring Data MongoDB
├── document     # Entidades @Document
├── dto          # Records de entrada/salida de la API
├── mapper       # Conversión document <-> dto
├── exception    # Excepciones de dominio + manejo global de errores
├── security     # Autenticación, autorización y roles
└── util         # Slugs, HMAC-SHA-256, clasificación de bots, imágenes
```

Principios:

- El backend verifica permisos en **cada** operación (ocultar en UI no basta).
- Los errores de API son coherentes y no exponen secretos ni información interna.
- Los secretos se configuran fuera del código (variables de entorno).
- Los archivos se almacenan en MinIO por **clave de almacenamiento**, no por URL.

---

## Cómo ejecutar (desarrollo)

Scripts utilitarios en `scripts/`:

```bash
./scripts/test-local.sh            # suite completa (surefire + failsafe) contra el Mongo de compose
./scripts/test-local.sh QrApiIT    # una clase de test concreta
./scripts/deploy.sh                # build + up + recreate + espera healthy (salida con smoke curl)
./scripts/deploy.sh down           # parar (datos conservados)
./scripts/deploy.sh reset          # down -v (BORRA el volumen mongo-data, pide confirmación)
```

Comandos equivalentes a mano:

```bash
# Requisitos: Docker + Docker Compose y JDK 21 (para compilar fuera de Docker)
cp .env.example .env        # ajusta las contraseñas
docker compose up -d --build

# Pruebas en local (necesitan Mongo del compose arrancado):
export MONGO_URI="mongodb://libreqr:devlibreqrpass@localhost:27017/libreqr?authSource=libreqr"
cd backend && ./mvnw verify
```

- Mongo: `mongodb://localhost:27017` (base `libreqr`, usuario `libreqr`/`libreqr`).
- Backend: `http://localhost:${SERVER_PORT}` (por defecto `8080`; el `.env` de desarrollo
  también usa `8080`, coherente con `proxy.conf.json` del frontend).
- Salud: `GET /actuator/health` → `{"status":"UP"}` solo si el backend pudo conectar
  e inicializar Mongo.
- La base **no se borra** con `docker compose down`; solo con `docker compose down -v`.

### Frontend en desarrollo

```bash
cd frontend && npm start        # ng serve --proxy-config proxy.conf.json → http://localhost:4200
```

### Backend en local (hot reload)

```bash
cd backend && ./run-dev.sh      # lee credenciales del .env raiz y libera :8090 del contenedor
```

- **No** uses `./mvnw spring-boot:run` a secas: sin `MONGO_URI` el backend conecta anónimo
  a Mongo y falla con `error 13 (Unauthorized)`, y si el contenedor compose del backend
  está arriba colisiona el puerto (`SERVER_PORT` del `.env`, `8090`). `run-dev.sh` resuelve
  ambas cosas; para volver al contenedor: `docker compose up -d backend` desde la raíz.

- Requiere el backend escuchando en `:8080` (el proxy de `proxy.conf.json` reenvía `/api`
  y `/r` allí).
- El frontend **siempre** llama a rutas relativas `/api/...`: en dev las reenvía el proxy y
  en producción las sirve nginx bajo el mismo origen. Así la cookie de sesión
  (`libreqr_sid`, `SameSite=Lax`) funciona sin CORS.
- Si se ejecuta `ng serve` sin `--proxy-config` (p. ej. `npx ng serve` a secas), `/api` no
  se reenvía y el SPA devuelve `index.html` (200 falso) o 404: usar siempre `npm start`.

## Configuración de MongoDB

- Spring Boot **4.x** usa el prefijo `spring.mongodb.*` (el antiguo
  `spring.data.mongodb.*` está deprecado). Ver `application.yml`.
- La conexión se define por la **URI** (`MONGO_URI`), fuente única de verdad. En el
  contenedor se inyecta vía Compose apuntando al servicio `mongodb` y `authSource=libreqr`.
- El usuario de aplicación (`libreqr`, rol `readWrite` sobre `libreqr`) se crea de forma
  idempotente con `backend/src/main/resources/mongo/init/01-create-app-user.js`
  (se ejecuta en el arranque inicial del contenedor de Mongo).

---

## Modelo de datos

Colecciones (en plural) según el diagrama del documento. Modelos en `com.libreqr.document`.

- **users** — `id, email, name, created_at, updated_at`
- **campaigns** — `id, owner_id→users, name, description, created_at, updated_at, deleted_at`
- **qr_codes** — `id, owner_id→users, type(qr_type), status(qr_status), name, description,
  slug, payload, design_config(json), image_url, created_at, updated_at, deleted_at`
- **campaign_qrs** — `campaign_id→campaigns, qr_code_id→qr_codes, added_at`
  (PK compuesta campaign_id+qr_code_id)
- **scan_events** — `id, qr_code_id→qr_codes, scanned_at, visitor_hash, country_code,
  region, city, device_type, operating_system, browser, is_bot, created_at`

Enums: `qr_type = url | text | email | wifi`, `qr_status = active | inactive`.
Tipos: `json → Map<String,Object>`, `uuid → UUID`, `timestamp → Instant`.
Nombres: se persisten en **camelCase** (default de Spring Data, sin `@Field`); el diagrama
se mantiene en camelCase para coincidir. UUID con `spring.mongodb.representation.uuid=standard`.

---

## API REST (v1 provisional)

**Autenticación (Fase 2, 2026-11-13)** — el frontend **ya no manda el ownerId**:

- **Sesión cookie-servidor**: `POST /api/auth/register` → `POST /api/auth/login` deja la
  cookie `libreqr_sid` (HttpOnly, SameSite=Lax, 14 días). El navegador queda autenticado.
- **API keys**: con sesión hecha, `POST /api/keys` crea una clave `lqr_...` que se muestra
  **una sola vez**; se usa en `Authorization: Bearer lqr_...` (integraciones/scripts).
- En BD **solo se guardan hashes SHA-256** (tokens de sesión, claves y contraseñas con
  salt). Pendiente de mejorar: bcrypt/argon2 para contraseñas.
- `/api/**` sin sesión ni key → **401**. Públicos: `/r/{slug}`, `/actuator/health` y
  `/api/auth/*`. Registro abierto por defecto (`libreqr.registration.open`; modo
  invitación pendiente).
- ⚠️ **Solo para tests** existe `libreqr.dev.allow-header-owner` (acepta `X-User-Id`);
  en producción debe estar a `false` (valor por defecto).

| Método y ruta | Descripción |
| --- | --- |
| `POST /api/auth/register` · `/login` · `/logout` | Registro / sesión cookie / revocar sesión. |
| `POST /api/keys` · `GET /api/keys` · `DELETE /api/keys/{id}` | Crear (devuelve el valor una vez) / listar (solo prefijo) / revocar claves. |
| `POST /api/qr` | Crear QR (valida contenido por tipo, REQ-QR-02). 201 + `Location`. |
| `GET /api/qr?page=&size=&sort=` | Lista paginada del usuario (excluye borrados lógicos). |
| `GET /api/qr/{id}` · `PUT /api/qr/{id}` | Consultar / editar (en QR url cambia destino sin tocar el slug, REQ-QR-07). |
| `PATCH /api/qr/{id}/deactivate` | Desactivar sin eliminar (REQ-QR-09). |
| `DELETE /api/qr/{id}` | Borrado lógico (REQ-QR-10). |
| `GET /api/qr/{id}/metrics?from=&to=` | Métricas del QR (ISO-8601; defecto: últimos 30 días). |
| `POST/GET/PUT/DELETE /api/campaigns…` | CRUD de campañas con paginación igual que QRs. |
| `POST /api/campaigns/{id}/qrs/{qrId}` | Añadir QR propio y vivo a la campaña (duplicado → 409). |
| `GET /api/campaigns/{id}/qrs` · `DELETE …/qrs/{qrId}` | Listar / quitar (quitar **no** elimina el QR, REQ-CAM-05). |
| `GET /api/campaigns/{id}/metrics?from=&to=` | Métricas agregadas de la campaña. |
| `GET /r/{slug}` | **Redirección** del QR dinámico (público, anónimo). |

Errores en formato RFC 7807 (`ProblemDetail`) con tipo `urn:libreqr:error:<código>`.
Propiedad de recursos ajenos → **404** (no revela existencia).

## Redirección y escaneos (`/r/{slug}`)

- Cada acceso registra un **scan_event antes de redirigir** (REQ-MET-01). QR desactivado →
  **410** con página "ya no está operativo"; slug inexistente o QR estático → 404/400.
- **Bot vs humano**: clasificación aproximada por user-agent (`ScanClassifier`); los bots
  se guardan con `isBot=true` y no suman como visitantes únicos.
- **Visitante único (estimación)**: cookie `libreqr_vid` (HttpOnly, SameSite=Lax, ~398 días)
  con id aleatorio; en el evento se guarda solo su **HMAC-SHA-256** (`visitorKeyHash`),
  nunca el valor original (`VisitorKeyService`).
- ⚠️ **Producción**: fijar `LIBREQR_VISITOR_SECRET` (propiedad `libreqr.visitor.secret`).
  Sin secreto, cada arranque deriva una clave aleatoria y los hashes dejan de ser
  comparables entre reinicios.
- Sin geoip: `countryCode/region/city` quedan null (REQ-MET-07: no inventar).

## Métricas (REQ-MET-02..09)

- Separan **escaneos totales / humanos / bots** y muestran **visitantes únicos estimados**
  (hashes de cookie distintos). En campaña los únicos se calculan sobre **todos** los QRs
  (no sumando los de cada QR).
- Incluyen: media diaria, día y hora punta (UTC), primer/último escaneo, comparativa con el
  periodo anterior equivalente, QR más/menos escaneado, % de QRs activos con escaneos y
  distribución por dispositivo (país pendiente de geoip).
- Sin visitas: ceros y campos null (estado vacío claro, REQ-MET-09).

### Configuración de pruebas

`backend/src/test/resources/application.properties` fija `MONGO_URI` al Mongo del
docker compose. Los `*IT` corren con `./mvnw verify` (failsafe) y purgan sus datos para
ser deterministas.

---

## Historial de acciones

### 2026-11-09 — Estructura base del backend Spring Boot

- Se creó la estructura de paquetes base en `backend/src/main/java/com/libreqr/`:
  `config`, `controller`, `service`, `repository`, `document`, `dto`, `mapper`,
  `exception`, `security` y `util`, cada uno con su `package-info.java` descriptivo.
- Se creó este `PLAN.md` con el plan director para que las sesiones futuras sigan los
  mismos objetivos, criterios y orden de trabajo.
- Se actualizó este `README.md` como registro de acciones y convenciones.
- Verificado con `./mvnw compile` bajo **Java 21** (Spring Boot 4.1.2). ✔

### 2026-11-09 — Conexión a MongoDB + orquestación con Docker

- **Dependencias**: se añadieron `spring-boot-starter-web`, `spring-boot-starter-data-mongodb`
  y `spring-boot-starter-actuator` al `pom.xml`.
- **Configuración** (`application.yml`): conexión a MongoDB mediante `spring.mongodb.uri`
  parametrizada con `MONGO_URI` (default `mongodb://localhost:27017/libreqr`); se expone
  `/actuator/health`. Se eliminó el `application.properties`.
- **Inicialización idempotente** (`config/MongoCollectionInitializer`): al arrancar hace
  `ping` y crea las colecciones que falten (`users`, `invitations`, `qr_codes`, `campaigns`,
  `campaign_qrs`, `scan_events`); no borra ni duplica; si Mongo no está disponible lanza y
  el servicio **no** queda "listo".
- **Docker Compose** (raíz): servicio `mongodb` (imagen `mongo:7`, `--auth`, healthcheck con
  ping) con volumen persistente `mongo-data`; servicio `backend` que referencia el nuevo
  `backend/Dockerfile` multi-stage, encadenado con `depends_on: service_healthy`.
- **Dockerfile** (`backend/`): multi-stage Maven/JDK21 → JRE21 + `curl` para healthcheck.
- **Entorno**: `.env.example` versionable y `.env` local (ignorado); `.gitignore` en la raíz
  excluye secretos; `.dockerignore` en el backend.
- **Usuario de app**: `mongo/init/01-create-app-user.js` crea `libreqr` (readWrite) de forma
  idempotente; la URI usa `authSource=libreqr`.
- **Decisión**: el backend en Compose usa `restart: "no"` (en desarrollo conviene ver el
  error; la robustez de reintento la dará el orquestador en producción).
- **Verificado end-to-end**: `docker compose up` → backend conecta, crea las 6 colecciones,
  `/actuator/health` = `UP`; segundo arranque las encuentra "ya presentes" (idempotente) y
  el volumen sobrevive a `docker compose down`. ✔

### 2026-11-09 — "Mongo connect" (MongoTemplate) + test de humo

- **MongoTemplate**: se apoya en el **autoconfigurado** por Spring Boot (no hace falta un
  `@Bean` propio). Es el acceso a datos que usarán los futuros `repository`. Se eliminó el
  `config/MongoConfig` redundante que solo redefinía el mismo bean con los mismos args.
- **Test de humo** (`MongoConnectionIT`): inyecta el `MongoTemplate` y hace `ping` a la BD
  (no prueba consultas de negocio). Requiere Mongo accesible vía `MONGO_URI`.
- **Verificado**: `./mvnw package` OK; `MongoConnectionIT` en verde contra el Mongo del
  Compose; `docker compose up` crea las colecciones y `/actuator/health` = `UP`. ✔

### 2026-11-09 — Modelos (documentos) de MongoDB

- Se crean los modelos en `com.libreqr.document` a partir del diagrama (dbdiagram) pasado
  por el usuario. Colecciones **en plural** (corrección del dbdiagram, que venía en singular).
  Son `record` de Java 21 anotados con Spring Data MongoDB; solo modelos, sin DAL/consultas.
- Archivos: `User`, `Campaign`, `QrCode`, `CampaignQr`, `ScanEvent` + enums `QrType`
  (url/text/email/wifi) y `QrStatus` (active/inactive).
- Se respetan los nombres de coleccion elegidos por el usuario en `REQUIRED_COLLECTIONS`
  (plural): `users, qr_codes, campaigns, campaign_qrs, scan_events`.
- **Convencion de nombres**: los documentos se guardan en **camelCase** (comportamiento por
  defecto de Spring Data MongoDB, sin `@Field`). El usuario modificara el diagrama para que
  las claves cuadren en camelCase. No se usa `SnakeCaseFieldNamingStrategy`.
- **Verificado**: `./mvnw compile` OK bajo Java 21. ✔

### 2026-11-10 — Repositorios (CRUD + paginación)

- Se crean en `com.libreqr.repository` los 5 repositorios Spring Data (heredan
  `MongoRepository`, que ya incluye CRUD + paginación/orden):
  `UserRepository`, `CampaignRepository`, `QrCodeRepository`, `CampaignQrRepository`,
  `ScanEventRepository`.
- Consultas derivadas clave:
  - `QrCodeRepository.findByOwnerIdAndDeletedAtIsNull(..., Pageable)` y variantes por
    tipo/estado, y `findBySlugAndDeletedAtIsNull` (redirección de QR dinámico).
  - `CampaignRepository.findByOwnerIdAndDeletedAtIsNull(..., Pageable)`.
  - `CampaignQrRepository.findByCampaignId`, `existsByCampaignIdAndQrCodeId`,
    `deleteByCampaignIdAndQrCodeId`.
  - `ScanEventRepository` por QR y rango de fechas, conteos totales y sin bots.
- El borrado lógico (`deleted_at IS NULL`) se expresa con `DeletedAtIsNull` para que la
  paginación de campañas y QRs excluya los eliminados (REQ-QR-10 / REQ-CAM-05).
- **Decisión (tabla de relación)**: `campaign_qrs` tiene PK compuesta
  `(campaign_id, qr_code_id)`; en Mongo se modela con `@Id` String = `campaignId_qrCodeId`.
  (Nota: Spring Data 4.x eliminó los callbacks tipo JPA como `@PrePersist`; el id se
  calcula en la fábrica `CampaignQr.of(...)` que extiende `AbstractAggregateRoot`.)
- **Verificado**: build OK; `RepositorySmokeIT` en verde contra el Mongo del Compose
  (insert → paginación por owner → búsqueda por slug → alta/exists/baja de la relación). ✔

### 2026-11-10 — API REST de QRs (vertical completa)

- **DTOs**: `QrUpsertRequest` (validaciones jakarta), `QrResponse` (incluye `editable`).
- **Mapper** `QrMapper`; **servicio** `QrService` (validación por tipo REQ-QR-02, ciclo de
  vida, aislamiento por owner → 404 para ajenos); **controller** `QrController` con
  paginación `@PageableDefault(size=20, sort=createdAt DESC)` (REQ de paginación pedida).
- **Excepciones de dominio** con `httpStatus()` propio + `GlobalExceptionHandler` (RFC 7807).
- `SlugGenerator` (10 chars, alfabeto sin ambiguos); `WebConversionConfig` (UUID/Instant).
- Dependencias: `starter-validation`; test: `starter-webmvc-test` (paquete nuevo SB4
  `org.springframework.boot.webmvc.test.autoconfigure`) y `maven-failsafe-plugin` para
  que `./mvnw verify` ejecute los `*IT`.
- **Verificado**: `QrApiIT` 7/7 (alta, validaciones, paginación, edición sin cambiar slug,
  desactivar+eliminar, aislamiento). Smoke HTTP real en Docker → 201. ✔

### 2026-11-12 — API REST de campañas

- **DTOs** `CampaignUpsertRequest/Response`, `CampaignQrResponse`; `CampaignMapper`;
  **servicios** `CampaignService` (CRUD paginado + borrado lógico) y `CampaignQrService`
  (asociar/listar/quitar; solo QRs propios y vivos; duplicado → 409).
- **Controller** `/api/campaigns` con la **misma paginación** que QRs; `DELETE …/qrs/{qrId}`
  quita la relación **sin borrar el QR** (REQ-CAM-05); borrar campaña no borra sus QRs.
- **Verificado**: `CampaignApiIT` 9/9 en verde. Suite: `mvn verify` corre todo (se añade
  `src/test/resources/application.properties` con `MONGO_URI` para que los tests no
  dependan de variables del shell). ✔

### 2026-11-12 — Redirección de QRs dinámicos + métricas

- **`GET /r/{slug}`** (`RedirectController` + `RedirectService`): registra el escaneo antes
  de redirigir (REQ-MET-01); 302 al destino; **410 + HTML UTF-8** si el QR está desactivado
  (REQ-QR-09); 404 si el slug no existe; los QRs estáticos no redirigen (REQ-MET-08).
- **Identificación**: cookie `libreqr_vid` (HttpOnly/SameSite=Lax/~398 días, id aleatorio) y
  `VisitorKeyService` guarda en el evento solo el **HMAC-SHA-256** (`visitorKeyHash`).
  ⚠️ En producción fijar `libreqr.visitor.secret` (sin él, clave aleatoria por arranque y
  los hashes pierden comparabilidad entre reinicios).
- **`ScanClassifier`**: bot/humano (aproximado, user-agent), dispositivo/OS/navegador;
  día y hora punta en UTC. Sin geoip: país null (REQ-MET-07).
- **`MetricsService`** + endpoints `GET /api/qr/{id}/metrics` y
  `GET /api/campaigns/{id}/metrics` (periodo ISO `from/to`, defecto 30 días):
  totales/humanos/bots, **únicos = hashes distintos** (en campaña sobre todos sus QRs, no
  suma de únicos), media diaria, día/hora punta, primero/último escaneo, **comparativa con
  periodo anterior**, QR más/menos escaneado, % QRs activos con escaneos, distribución por
  dispositivo. Estado vacío sin visitas (REQ-MET-09).
- Índices declarativos `@Indexed` en `scan_events.qrCodeId` y `scannedAt` (se aplicarán al
  activar auto-index o vía migración explícita).
- **Verificado**: `MetricsApiIT` 6/6 (bots/únicos/410/404/agregación campaña/estado vacío;
  cada test purga sus eventos → determinista). Suite completa `mvn verify`: **25 tests,
  0 fallos**. Smoke en Docker: escaneo → 302 y métricas coherentes. ✔

### 2026-11-13 — Acuerdos de alcance frontend/backend (sin código)

- **Fase 3 (imagen QR, personalización)** y **Fase 5 (visualización de métricas)** las
  representa el **frontend**; el backend queda responsable de **recopilar y exponer** los
  datos correctos para pintarlos.
- Se añaden al plan los trabajos de backend que eso implica: endpoint de imagen PNG/JPG +
  MinIO (REQ-QR-05/06), agrupación `group=day|week|month` con `buckets` precalculados
  (REQ-MET-06), semántica clara de `totalScans`/`botScans` en el DTO, y país/región según
  fuente geoip (seguirá null sin fuente fiable, REQ-MET-07).
- **Autenticación del frontend**: se adopta **API keys** (`Authorization: Bearer lqr_...`,
  guardadas hasheadas) como siguiente trabajo de la Fase 2; sustituirá al header
  provisional `X-User-Id`. Detalle en `PLAN.md` (Fase 2).

### 2026-11-13 — Autenticación: sesión cookie-servidor + API keys (Fase 2)

- **Colecciones nuevas**: `sessions` (`Session`) y `api_keys` (`ApiKey`); `users` pasa a
  usarse con `UserAccount` (email único, rol `USER`/`ADMIN`, contraseña con salt +
  SHA-256; se retira el `User`/`UserRepository` anterior). Se añaden sus repositorios.
- **`security/`**: `CredentialsCrypto` (tokens aleatorios, SHA-256, prefijo mostrable),
  `AuthService` (registro con `libreqr.registration.open`, login → sesión de 14 días,
  logout, alta/listado/revocación de keys), `AuthController` (`/api/auth/*`, emite/limpia
  la cookie `libreqr_sid`) y `KeyController` (`/api/keys`, protegido por sesión).
- **`ApiAuthFilter`** (protege `/api/**`, deja pasar `/api/auth/*`): resuelve identidad por
  cookie de sesión y después por `Authorization: Bearer lqr_...`; compara **hashes** contra
  BD, descarta revocadas/caducadas y actualiza `lastSeenAt`/`lastUsedAt`; sin identidad →
  **401** con `urn:libreqr:error:unauthenticated`.
- **Identidad en controladores**: anotación `@CurrentUser` + `AuthenticatedUser` inyectados
  por `CurrentUserArgumentResolver`/`WebMvcConfig`; `QrController`, `QrMetricsController` y
  `CampaignController` ya no leen `X-User-Id`. El header sigue existiendo **solo** con
  `libreqr.dev.allow-header-owner=true` (activado únicamente en tests).
- **Verificado**: `AuthApiIT` 8/8 (registro, duplicado 409, login + cookie, password
  incorrecta 400, sesión autentica, key creada/visible una vez/usable con Bearer, revocar →
  401, logout invalida sesión). Suite `mvn verify`: **33 tests, 0 fallos**. Smoke en
  Docker: register 204 → login 204 con `Set-Cookie` → key `lqr_...` →   `GET /api/qr` con
  Bearer **200**, sin credenciales **401**. ✔

### 2026-11-16 — Frontend: reorganización por features y limpieza (pre-Fase 6)

- **Estructura**: se reorganiza `frontend/src/app` en `core/` (modelos de métricas,
  utilidades de filtrado/orden, `LibreQrService`), `shared/components/` (ui-button, ui-tabs,
  metric-card, panel, list-filters, detail-tab-group, state-card, not-found…) y
  `features/` (`qr`, `campaign`, `dashboard`) con `models/` + `pages/` por pantalla y
  `*.routes.ts` propios. Se elimina `pages/` plano, `services/` duplicado y barrels muertos.
- **Enrutado**: `app.routes.ts` pasa a **lazy** con `loadChildren` por feature
  (chunks separados en el build). Se quitan rutas muertas (`qr/unavailable`, subvistas
  `codes`/`stats` duplicadas del detalle).
- **Modelos tipados**: `QrItem`/`Campaign` con enums `QrStatus`/`QrType`/`CampaignStatus`
  en inglés; las etiquetas visibles se mapean con `*_LABELS` (prepara la i18n de la Fase 6).
  Se eliminan los `any`.
- **Componentes**: todo a `standalone` + `inject()` + `OnPush` + señales
  (`signal`/`computed`/`input()`/`output()`) y control flow `@if/@for`. El filtrado y
  orden de listas se centraliza en `core/utils/list-filtering.ts` (antes duplicado en cada
  página). Detalle de QR y campaña comparten `app-panel`, `app-metric-summary` y
  `app-detail-tab-group`.
- **Estilos**: `styles.scss` global pasa de 1722 a ~180 líneas (tokens + base + clases
  compartidas mínimas); los estilos de layout van a `app-layout.component.scss` y cada
  componente usa tokens vía `@use 'tokens'` (`stylePreprocessorOptions.includePaths`).
- **Dependencias**: se retiran `chart.js`/`ng2-charts` (sin uso tras el rediseño del
  dashboard; se reintegrarán con las gráficas de métricas de la Fase 6).
- **Verificado**: `ng build` OK (chunks `campaign-routes`/`qr-routes`/`dashboard-routes`)
  y `ng test` **9/9** (nuevos specs de `filterList` y `LibreQrService`). ✔
- **Tablas + paginación**: nuevo `app-pagination` propio (sin librerías externas:
  ventana de páginas con elipsis, accesible con `aria-current`/labels) sobre utilidades
  puras `core/utils/pagination.ts` (`slicePage`/`clampPage`/`pageWindow`) con interfaz
  `page/pageSize/total` ya compatible con el `Page` de Spring. Las listas de QRs y
  campañas paginan (tamaño 5 con datos mock, constante `PAGE_SIZE`) y vuelven a la página
  1 al cambiar filtros/orden. Estilos de tabla centralizados en el mixin
  `src/styles/_table.scss` (`.table-card`); se retira el selector duplicado.
- **Filtro de estado**: el select "Estado" de campañas se elimina (duplicaba las
  pestañas de estado del nav en todas sus posiciones); las pestañas son ahora la única
  fuente de filtrado por estado.
- **Verificado (2)**: `ng build` sin errores/warnings y `ng test` **20/20** (nuevos specs
  de `pagination` y `filterList`). ✔

### 2026-11-17 — Conexión del frontend con el backend real (Fase 6)

Se sustituyen los datos mock por llamadas HTTP reales a la API de la Fase 1–2:

- **Auth** (`features/auth` + `core/services/auth.service.ts`): páginas de login y registro
  (`/login`, `/register`, fuera del layout), `AuthService` con sesión sondeada (`ensureSession`
  memoizado contra `GET /api/campaigns?size=1`; no existe `/me` y la cookie `libreqr_sid` es
  HttpOnly), `authGuard` en el área privada y `authInterceptor` que en 401 limpia la sesión y
  redirige a `/login?redirect=…`. Botón "Cerrar sesión" en el sidebar. Registro abierto por
  defecto (`libreqr.registration.open=true`).
- **Modelos espejo del backend**: ids **UUID string**, QR con `payload`/`slug`/`description`/
  `imageUrl`/`editable` y `status: active|inactive` (ya no `paused`); campaña solo
  `name`/`description`/fechas (sin estado/escaneos propios); tipos `Page<T>` (plano, campo
  `number`), `QrMetrics`/`CampaignMetrics` y `ApiProblem` (RFC 7807, `problemMessage()`).
- **Servicios HTTP**: `QrApiService` (`/api/qr`: list/get/create/deactivate/delete/metrics) y
  `CampaignApiService` (`/api/campaigns`: CRUD + vincular/desvincular QRs + métricas).
- **Paginación y orden de servidor**: las listas usan `?page&size&sort` (Spring `Pageable`)
  reutilizando `app-pagination`. Se retiran buscador y pestañas de estado de las listas
  porque la API aún no admite filtro por texto/estado (apuntado en `doc/PLAN.md`).
- **Páginas**: detalle de QR con métricas reales (humanos/bots/únicos/media/día punta),
  copiar enlace corto `/r/{slug}`, desactivar y eliminar (confirmación en 2 pasos, sin
  `window.confirm`); detalle de campaña con métricas agregadas, tabla de QRs vinculados con
  quitar/vincular; borrado de campaña. Dashboard con totales (`totalElements`) y recientes.
- **Proxy de dev**: `proxy.conf.json` reenvía `/api` y `/r` a `localhost:8090`; `npm start`
  lo aplica (`ng serve --proxy-config`). El frontend llama siempre a `/api` relativo (mismo
  origen → cookie sin CORS). Documentado en "Cómo ejecutar".
- **Borrado**: `data/mock-data.ts`, `LibreQrService`, `list-filtering.ts`, `list-preferences.ts`,
  `ui-tabs`, `detail-tab-group`, `metric-summary`, `metrics.model.ts` (todo muerto tras la
  migración). `ListFiltersComponent` queda con búsqueda opcional y opciones de orden
  proporcionadas por cada página; `ui-button` gana la variante `danger`.
- **Verificado**: `ng build` sin errores y `ng test` **12/12**. E2E real contra backend en
  `:8090` (registro, login con cookie, crear campaña/QR, vincular, métricas, desactivar,
  401 sin cookie) y flujo completo a través del proxy de `:4200` (register/login 204 con
  `libreqr_sid`, lista paginada 200 con cookie, 401 sin ella). ✔

### 2026-11-17 — Scripts de testing y despliegue local

- `scripts/test-local.sh`: asegura el Mongo del compose (espera healthcheck), fija
  `MONGO_URI` con credenciales de desarrollo y ejecuta `./mvnw verify` (o `-Dtest=<clase>`
  si se le pasa un argumento).
- `scripts/deploy.sh`: copia `.env` desde `.env.example` si falta, construye la imagen del
  backend, `up -d --force-recreate` (evita contenedores antiguos caídos — causa de un
  fallo visto), espera a `healthy` y muestra URL + smoke de registro/login. Modos `down`
  (conserva datos) y `reset` (borra el volumen `mongo-data` con confirmación).
- **Verificado**: `deploy.sh` deja backend+Mongo healthy con `/actuator/health` UP;
  `test-local.sh MongoConnectionIT` en verde; sintaxis `bash -n` OK en ambos. ✔

### 2026-11-17 (2) — Filtros de servidor y restauración de la UX de listas

El buscador y las pestañas de estado se restauran **sin mentir**: ahora el filtrado lo
hace el servidor (patrón profesional: Mongo filtra, el cliente pide la ventana a pintar).

- **Backend**: `GET /api/qr` acepta `?search=` (regex case-insensitive sobre
  nombre/descripción, `Pattern.quote` contra inyección de regex) y `?status=`;
  `GET /api/campaigns` acepta `?search=`. Implementado con `MongoTemplate` + `Criteria`
  en `QrService`/`CampaignService` (criterios opcionales, paginación coherente con
  `count` + `PageImpl`).
- **Conteo de escaneos por lotes**: `POST /api/qr/scan-counts` (`{"ids":[...]}`, máx. 100)
  devuelve `id -> escaneos humanos` para la tabla en una sola petición; solo cuenta QRs
  propios y no borrados (los ajenos se omiten).
- **Frontend**: recuperados buscador con debounce de 300 ms (pestañas y orden restablecen
  la página a 1), componente `ui-tabs` accesible (`role=tablist`) con pestañas
  Todos/Activos/Inactivos, y columna "Escaneos" alimentada por el batch.
- **Pruebas**: ITs nuevos (`QrApiIT` 11/11: búsqueda por nombre/descripción, estado,
  scan-counts propios/ajenos/vacíos; `CampaignApiIT` 10/10: búsqueda). `./mvnw verify`
  completo en verde. Frontend: `ng build` OK y `ng test` 12/12. E2E por proxy verificado
  (search por nombre y descripción, filtro de estado, scan-counts). ✔
- **Nota de entorno**: el backend de desarrollo corre en el contenedor Compose
  `libreqr-back` (:8090). Tras tocar código Java hay que reconstruirlo:
  `docker compose up -d --build backend`.

### 2026-11-18 — Runner local del backend (`backend/run-dev.sh`)

- `./mvnw spring-boot:run` a secas fallaba de dos formas: sin `MONGO_URI` el init de
  MongoDB aborta la app (`Unauthorized`, el Mongo de compose exige credenciales) y, con
  credenciales, el contenedor compose ya ocupaba `:8090` (el plugin de Maven **no** lee
  `.env`; verificado).
- Nuevo `backend/run-dev.sh`: carga el `.env` raíz (secretos fuera del código), para el
  contenedor compose del backend para liberar `:8090` y arranca `spring-boot:run` con
  `MONGO_URI`/`SERVER_PORT` correctos. Verificado: Tomcat local en `:8090`, login y
  filtros funcionando a través del proxy `:4200`. Para volver al contenedor:
  `docker compose up -d backend`.

### 2026-11-19 (2) — Asignación obligatoria QR↔campaña, cascado de estado y reactivación

- **QR ↔ campaña**: `QrUpsertRequest` exige `campaignId` (400 si falta). Al crear, la
  campaña debe existir, ser propia y estar **activa** (409 si no). El QR guarda
  `campaignId` (campo denormalizado) y la relación `campaign_qrs` queda reflejada al
  crear; editar el QR puede cambiarlo de campaña (moviendo el vínculo). Un QR solo puede
  vincularse a una campaña: `POST /api/campaigns/{id}/qrs/{qrId}` responde 409 si el QR
  pertenece a otra campaña o si la campaña no está activa. `DELETE .../qrs/{qrId}`
  desasigna (el QR sobrevive sin campaña, REQ-CAM-05).
- **Cascado**: pausar o finalizar una campaña (`PATCH /api/campaigns/{id}/status`) pone
  sus QRs **inactivos**. Reactivar la campaña NO reactiva los QRs automáticamente.
- **Reactivación de QR**: nuevo `PATCH /api/qr/{id}/reactivate`. Devuelve 409 si la
  campaña asociada no está activa (coherente con REQ-QR-09: no redirigir desde campañas
  no activas). Botón "Reactivar" en la ficha del QR cuando está inactivo.
- **Frontend**: crear QR ahora exige campaña (select obligatorio, opciones = campañas
  activas); lista de QRs con columna "Campaña"; ficha de QR muestra la campaña enlazada;
  la pestaña de estado, el buscador y el orden siguen yendo al servidor.
- **Puerto unificado a 8080**: el proxy del frontend apuntaba a 8080 pero `.env` decía
  8090 (de ahí los 502). Todo el desarrollo se alinea en **8080** (`SERVER_PORT=8080` en
  `.env`, `run-dev.sh` lo propaga; Compose publica `${SERVER_PORT}:8080`).
- **Pruebas**: `./mvnw verify` **45/45** (nuevos: 400 sin campaña, cascado
  pausar→inactive, 409 al reactivar con campaña pausada, reactivación tras reactivar la
  campaña, 409 al vincular a campaña de otro dueño/no activa, campaña por defecto
  `active` + `?status=`). `ng build` OK, `ng test` 12/12. E2E por proxy `:4200` verificado
  paso a paso. Ojo: un `target/classes` sucio con clases del paquete por defecto (ECJ del
  IDE) provocaba `NoClassDefFoundError: QrType`; `./mvnw clean` lo resuelve. ✔

### 2026-11-19 (3) — Cascado simétrico campaña↔QR

Por indicación del usuario, al reactivar una campaña sus QRs también se reactivan
(cascado simétrico en `CampaignService.changeStatus`: `active` propaga `active`,
`paused|finished` propaga `inactive`). `PATCH /api/qr/{id}/reactivate` y su botón se
mantienen (útiles cuando un QR se desactiva a mano con la campaña activa). IT
`reactivarCampanaReactivaSusQrs` sustituye al anterior; `./mvnw verify` 45/45 y E2E por
proxy (pausada → inactive, reactivada → active). ✔

### 2026-11-19 (4) — `app-table-card`: armazón de tabla reutilizable

- Nuevo componente en `shared/components/table-card/`: marco de tabla (mixin
  `_table.scss`), estados carga/error (+reintentar)/vacío y paginación opcional
  (`totalItems = null` ⇒ sin paginación). La página proyecta su `<table>` como contenido.
- `qr-list`, `campaign-list` y la tabla de QRs de `campaign-detail` usan ahora
  `app-table-card` (antes cada uno repetía los bloques @if loading/error/empty +
  `app-pagination`). Los filtros ya eran `app-list-filters` independientes.
- Purga de scss muertos por el camino (`qr-list.component.scss`,
  `campaign-list.component.scss`, `.qr-table-card`/`.link-qr-form` de campaign-detail).
- `ng build` OK y `ng test` 12/12. ✔
- **Corrección de estilos**: el mixin metido en los estilos del componente no se aplicaba
  al `<table>` proyectado (la encapsulación emulada scopea con `_ngcontent-...` y el
  contenido proyectado pertenece al componente padre). `.table-card { @include data-table }`
  pasa a **`styles.scss` (global)**, que es lo correcto para una clase que viste contenido
  proyectado; el componente conserva solo sus estados (carga/error/vacío/reintentar).

### 2026-11-19 (5) — `ListQueryState`: lógica común de listas

- Confirmado: `qr-list`, `campaign-list` y la tabla del detalle de campaña usan
  `app-table-card` + `app-list-filters`.
- Nuevo `core/utils/list-query-state.ts`: centraliza las señales y el comportamiento
  duplicado de ambas listas (página, orden, búsqueda con debounce, pestaña de estado,
  loading/error, reset a página 1 al filtrar, helpers `searchParam()/statusParam()`).
  Cada página queda solo con SU consulta (la llamada al servicio y el render de filas).
- Spec de la utilidad (`list-query-state.spec.ts`). `ng build` OK, `ng test` **15/15**. ✔

### 2026-11-19 (6) — Filas navegables + miniatura QR en las tablas

- **Fila clicable**: `qr-list`, `campaign-list`, la tabla de QRs del detalle de campaña y
  los paneles del dashboard navegan al objeto al hacer click en cualquier fila
  (`.row-click` con `cursor:pointer`; los botones internos usan `stopPropagation` y se
  conservan los enlaces "Ver" como ruta accesible por teclado).
- **`qr-thumb`** (`shared/components/`): miniatura SVG con `qr-code-styling` (dependencia
  ya existente) en la primera columna de las tablas de QRs (lista, detalle de campaña y
  dashboard). El contenido codificado es el **enlace corto** `/r/{slug}` en QRs tipo url
  (escaneable y medible) y el payload en el resto (`qrShareContent()` en el modelo QR).
  Pendiente de sustituir por `imageUrl` cuando el backend sirva imágenes por MinIO.
- `ng build` OK y `ng test` 15/15. ✔

### 2026-11-19 (7) — Diseñador de QR en la creación (marco, forma, logo, colores)

- `create-qr` pasa a layout de 2 columnas: formulario (1 contenido, 2 diseño) + panel
  derecho pegajoso (3) con **vista previa en vivo** (QR real de 220 px), aviso de campos
  obligatorios y botón **Descargar código QR** (PNG exportado en el navegador con
  `qr-code-styling`).
- Paso de diseño: marcos (sin marco/cuadrado/redondeado/suave), formas de trama
  (cuadrados/redondos/classy/classy-rounded/puntos), logo (sin logo / marca LibreQR) y
  colores (trama, marco, fondo) con selector + hex. Cada opción se previsualiza con un
  mini-QR real (`qr-thumb`).
- Modelo `features/qr/models/qr-design.ts`: `QrDesign` tipado + validación tolerante al
  leer (`designFromConfig`, cache por JSON para referencias estables). Sin config guardada
  ⇒ aspecto **neutro** (no inventar estilos). El backend sigue tratando `designConfig`
  como Map opaco (verificado round-trip por API).
- `qr-thumb` acepta `design` (mapeado a opciones de qr-code-styling) y expone
  `download()`. Las miniaturas de listas, dashboard y detalle usan el diseño guardado del
  QR. Pendiente: cuando el backend genere la imagen en MinIO, reutilizar `imageUrl`.
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (8) — Diseño del QR en pestañas + preview 100 % en vivo

- Marco/Forma/Logo pasan a **pestañas** (`ui-tabs`, una fila de opciones visible) — menos
  altura de formulario; los colores quedan siempre visibles debajo.
- Preview derecho confirmado reactivo: `content`/`design`/`size` son señales, el
  `effect` del `qr-thumb` repinta el SVG en cada tecla/click (sin debounce, a propósito,
  para feedback inmediato). Miniaturas de opciones usan patrón neutro con contenido vacío
  (qr-code-styling no admite data vacío).
- Fix: `viewChild(QrThumbComponent)` devolvía la primera miniatura (las opciones también
  son thumbs) y el PNG se exportaba con el diseño equivocado; se consulta por referencia
  `viewChild('bigThumb')`.
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (9) — Fix: preview reactivo + modelo de diseño fiel a qr-code-styling

- **Bug de repintado**: el `effect` de `qr-thumb` hacía `return` antes de leer las
  señales, así que no registraba dependencias y nunca re ejecutaba. Ahora lee
  `options()` siempre y decide (append la primera vez, `update()` después). Colores,
  marco, forma, esquinas y logo se reflejan al instante en el preview y en las
  miniaturas de opciones.
- **Conceptos separados** (antes el "marco" controlaba las esquinas):
  - *Marco* = banda de texto (`labelOptions`): sin marco / con texto (+ campo de texto,
    fuente Readex Pro cargada en `index.html`).
  - *Forma* = trama (`dotsOptions`: cuadrados/redondos/classy/classy-rounded/puntos) +
    esquinas (`cornersSquareOptions`: cuadradas/punto/suaves) + centro de esquinas
    (`cornersDotOptions`: cuadrado/redondo).
  - *Logo* y colores igual que antes.
- `QrDesign` ampliado (`frameText`, `cornerType`, `cornerDotType`) con migracion
  tolerante de configs antiguas en `designFromConfig`.
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (10) — Colores por pieza, degradado/fondo y logo propio

- **Fix colores (causa raiz)**: los inputs de color eran `ngModel` sin `name` dentro de
  `<form>` → Angular lanzaba NG01203 y ningun binding disparaba. Los inputs usan ahora
  `[ngModelOptions]="{ standalone: true }"` via el nuevo `app-color-field`.
- **Modelo de diseno ampliado** (`QrDesign`): color por pieza (`dotColor`, `cornerColor`,
  `cornerDotColor`, `frameTextColor`), `backgroundTransparent`, `gradient` (lineal
  trama→esquinas), logo `custom` con `logoData` (dataURL, max 300 KB) y `logoMask`
  (quitar el fondo detras del logo). Migracion tolerante de configs antiguas.
- **UI por pestana segun qr-code-styling**: *Marco* (sin/con texto + color del texto);
  *Forma* (trama + color trama/fondo + checks fondo transparente y degradado; esquinas +
  color del borde; centro de esquinas + color del centro); *Logo* (subida de archivo arriba,
  opciones sin/logo/Logo subido, check "eliminar el fondo detras del logo" al final).
  Se retira el bloque global "Colores".
- Ojo con el merge profundo de `update()`: al alternar degradado/solido y
  logo/mascara se envian explicitamente `undefined` en las claves inactivas.
- `ng build` OK, `ng test` 15/15, round-trip del `designConfig` completo verificado
  por API. ✔

### 2026-11-19 (11) — Simplificación del diseñador (sin fondo transparente/degradado)

- Retirados `backgroundTransparent` y `gradient` del modelo, de `optionsFor` y de la UI
  (el fondo es siempre el color elegido; la trama, color liso). El check de mascara del
  logo se mantiene.
- Nota estilos: qr-code-styling ofrece exactamente 5 tramas (square/rounded/dots/classy/
  classy-rounded), 3 esquinas (square/dot/extra-rounded) y 2 centros (square/dot) — ya
  estan todos expuestos; no hay mas variantes nativas.
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (12) — Preview 50/50 y QR mas grande

- `create-qr`: reparto del layout **50/50** y luego **60/40** (`3fr 2fr`), preview
  de 320 px y caja minima 360 px. Columna unica por debajo de 900 px. Build OK. ✔

### 2026-11-19 (13) — Diseñador reutilizable + edición post-creación

- `DEFAULT_QR_DESIGN.cornerColor` pasa a `#17232f`.
- Retirado `logoMask` (check "eliminar el fondo detrás del logo") del modelo, del
  diseñador y del mapeo `logoColor` de qr-thumb.
- Nuevo **`app-qr-designer`** (`features/qr/components/`): tabs Marco/Forma/Logo con
  colores por pieza y subida de logo, sacado de `create-qr` (`[(design)]` bidireccional).
  `create-qr` queda unos 200 lines mas ligero.
- **Editar el diseno tras la creacion**: boton "Editar diseño" en la ficha del QR; el
  `app-qr-designer` aparece bajo la preview (que refleja los cambios al vuelo) y Guardar
  envia `PUT /api/qr/{id}` reenviando el resto de campos sin tocar. Añadido
  `QrApiService.update()`. QRs antiguos sin `campaignId` no podrán guardar (400 del
  backend) hasta que se les asigne campaña.
- E2E por proxy: PUT de designConfig 200 + round-trip verificado. `ng build` OK,
  `ng test` 15/15. ✔

### 2026-11-19 (14) — Editor completo en la ficha del QR (destino en dinamicos)

- El boton de la ficha pasa a llamarse **"Editar"** y abre un editor completo: **nombre**,
  **destino/contenido** (habilitado solo si `editable`, i.e. QR dinamico tipo url — la
  imagen fisica apunta al enlace corto `/r/{slug}`, que NO cambia; solo cambia el destino
  de la redireccion, REQ-QR-07) y **descripcion**, junto al `app-qr-designer`.
- QRs estaticos: el campo de contenido sale deshabilitado con nota explicativa.
- `saveEdits()` hace `PUT /api/qr/{id}` con todos los campos (client-side valida
  nombre/payload no vacios; el servidor valida el formato por tipo). E2E: cambio de
  payload en dinamico -> slug intacto, destino nuevo. ✔

### 2026-11-19 (15) — "Editar QR" como pagina propia (/qr/:id/edit)

- `CreateQrComponent` funciona en dos modos segun la ruta (`withComponentInputBinding`
  bindea `:id`): **crear** (`/qr/new`) y **editar** (`/qr/:id/edit`), misma UI 60/40 con
  preview/descarga. En modo edicion: cabecera "Editar codigo QR", boton "Guardar
  cambios", tipo bloqueado (la imagen ya lo codifica), payload editable solo en QRs
  dinamicos, campana actual visible aunque este pausada, y el QR descargado/previsualizado
  usa el enlace corto real (inmutable) en QRs url.
- La ficha del QR ya no edita en linea: boton/enlace "Editar" a `/qr/:id/edit` (breadcrumb
  "Editar QR"). Eliminado el bloque inline anterior (menos codigo en qr-detail).
- `ng build` OK, `ng test` 15/15. (Frontend y backend locales parados a peticion del
  usuario; relanzar con `npm start` y `backend/run-dev.sh`.) ✔

### 2026-11-19 (16) — Fix modo edición: id por snapshot, botones alineados, nombre bloqueado

- El modo edicion salia vacio: `withComponentInputBinding` no estaba llegando al input
  `id` en esta ruta; el componente lee ahora el param con
  `ActivatedRoute.snapshot.paramMap` (fiable en los dos modos).
- Boton "Editar" de la ficha pasa a `ui-button` alineado con Desactivar/Eliminar (antes
  era un enlace suelto).
- En edicion, nombre y tipo quedan deshabilitados (con nota); estilos para inputs
  disabled. `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (17) — Pantalla de éxito de creacion redisenada

- `/qr/created?id=..` ya no es una tarjeta minima: cabecera "Tu codigo QR ya esta listo",
  grid de dos columnas con (izq) badge de estado, QR real con el diseno elegido (220 px),
  nombre + `/r/{slug}` y botones **Descargar PNG / SVG** (nota de usos), y (der) panel
  "Todo en su sitio" (campana enlazada, URL corta con boton Copiar, fecha + info de
  escaneos via scan-counts) y panel "El siguiente paso es conectar" (checklist de
  accions). Pie con "+ Crear otro codigo" y "Ver todos los codigos".
- Fallback si el QR no se puede cargar (seguir mostrando acciones).
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (18) — Dashboard con resumen real (`GET /api/stats/summary`)

- **Backend**: nuevo `StatsService` + `StatsController` (`GET /api/stats/summary`) →
  escaneos humanos y visitantes unicos del mes natural en curso y del mismo tramo del
  mes anterior (comparable, REQ-MET-05) + QRs/campanas activos y totales. IT nueva
  (`StatsSummaryIT`); `./mvnw verify` 47/47.
- **Frontend dashboard**: cards en el orden pedido — Escaneos totales y Visitantes
  unicos con comparativa tipo "+18,6% vs mayo" (verde si a alza, rojo claro si a baja,
  "Nuevo vs {mes}" si no habia dato), Codigos QR activos y Campanas activas con subtitulo
  gris "X en total". `metric-card` gana `trendText` y `subtitle`; servicio
  `StatsApiService`. En "Campanas recientes" el punto del color refleja el estado de la
  campana (verde/naranja/morado) con su etiqueta.
- `ng build` OK, `ng test` 15/15. Servidores parados: relanzar
  `backend/run-dev.sh` + `npm start` para verlo. ✔

### 2026-11-19 (19) — metric-card: pie uniforme y porcentajes siempre

- La comparativa (y el subtitulo) pasa a una linea de pie **debajo del numero** en todas
  las cards: mismo patron visual que "X en total". El pie siempre se renderiza (con
  `min-height`) para que las cuatro cards tengan **exactamente la misma altura**; grid de
  4 columnas fijas (2 en tablet, 1 en movil) y `height: 100%` en host y tarjeta.
- Sin mes anterior ya no dice "Nuevo": muestra **+100% vs {mes}** (0% si tampoco hay
  actividad). Colores: verde (alza), rojo claro (bajada). Se retira el input `trend`
  numerico obsoleto del componente.
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (20) — Dashboard: grafica de tendencia y campanas destacadas

- **Backend**: `GET /api/stats/daily-scans` (serie diaria del mes en curso, dias sin
  datos = 0) y `GET /api/stats/campaign-scans` (escaneos humanos del mes por campana,
  desc por volumen). `StatsSummaryIT` ampliada (3 tests); `./mvnw verify` 48/48.
- **Frontend**: fila nueva bajo las cards con 2 paneles a la misma altura (`3fr/2fr`,
  grid stretch y `app-panel` a flex para que la tarjeta rellene):
  - *Tendencia de escaneos* (subtitulo "Escaneos diarios · junio 2026", total del mes,
    leyenda) con nueva grafica de linea **SVG en casa** (`app-line-chart`: rejilla con
    4 ticks en formato es-ES, area, linea y punto final; sin librerias).
  - *Campanas destacadas* (top 4 con escaneos, barras CSS con porcentaje del maximo y
    linea de pie "«X» lidera… Concentra el Y% de los escaneos"; vacio => "Aun no hay
    escaneos este mes").
- `ng build` OK, `ng test` 15/15. Recordar relanzar el backend para los nuevos
  endpoints. ✔

### 2026-11-19 (21) — Fix gráficas: media query contaminada, aspecto proporcional y `app-bar-chart`

- **Causa del apilamiento**: una edicion anterior del SCSS metio la definicion de
  `.charts-grid` dentro de `@media (max-width: 1000px)`, asi que en pantallas anchas el
  contenedor no era grid (block puro => paneles apilados a todo ancho). Reescrito el
  SCSS del dashboard con las reglas a nivel correcto.
- **Grafica de linea sin estirarse**: quitado `preserveAspectRatio="none"`; el SVG escala
  proporcional (`width:100%, height:auto, max-height:260px`).
- **Modularidad**: barras extraidas a `app-bar-chart` (shared): items {label,value,key},
  max opcional, formato es-ES, `selectable` + `itemClick` (el dashboard navega a la
  campana al pulsar). Line chart y bar chart son componentes genericos reutilizables.
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (22) — Tendencia de escaneos con chart.js + reparto 70/30

- `app-line-chart` pasa a **chart.js 4** (instalada como dependencia, registrada con
  tree-shaking: LineController/Line/Point/Linear/Category/Filler/Tooltip). Mantiene la
  misma API `[points]`, asi que el dashboard no se entera del cambio de motor. Canvas
  envuelto en contenedor de 300 px con `maintainAspectRatio:false` (ocupa el panel
  entero, sin letterbox), tooltip index-mode, curva tension 0.35, colores del tema.
  Chart creado fuera del zona de Angular (`runOutsideAngular`) y actualizado por
  `effect` cuando cambian los puntos.
- Reparto de la fila de graficas **70/30** (`minmax(0,7fr) minmax(0,3fr)`).
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (23) — Grafica de tendencia a alto completo (panel `fill`)

- `app-panel` acepta `fill`: su tarjeta interior pasa a columna flexible a todo alto.
- El panel de *Tendencia de escaneos* usa `fill` y `app-line-chart` recibe `flex:1`
  (min 240 px): el canvas de chart.js (`maintainAspectRatio:false`) rellena el panel
  completo; desaparece el hueco blanco cuando la columna derecha es mas alta.
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (24) — Paneles de gráficas pegados y sin hueco derecho

- Causa del hueco: `.charts-grid app-panel { display:flex }` — como flex item sin
  grow, la tarjeta interior encojia al ancho de su contenido. Eliminado (el grid item
  block se estira solo y `.panel--fill` ya usa `height:100%`), gap 1.25rem => 1rem.
- Verificado con chromium headless midiendo el DOM real del patron: a 1440 px panel
  izq 771 px (69%), der 330 px (29.5%), separacion exacta de 16 px, sin espacio muerto.
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (25) — Fix NG0955 en el breadcrumb

- `@for (item of breadcrumbs(); track item)` fallaba en `/dashboard` porque la lista
  contenia 'Dashboard' dos veces (valor inicial + caso de ruta). Doble fix: track por
  `$index` y el generador de migas evita duplicar la voz consecutive. `ng build` OK,
  `ng test` 15/15. ✔

### 2026-11-19 (26) — Fix: la grafica de linea no mostraba nada

- El `effect` de `app-line-chart` (version chart.js) comprobaba `if (this.chart)` ANTES
  de leer `points()`: sin senales leidas en la primera pasada, el effect no registraba
  dependencias y jamas se re-ejecutaba cuando llegaban los datos (asincronos) =>
  grafico vacío para siempre. El effect lee ahora `points()` siempre y aplica despues.
- Anadido aviso superpuesto "Aun no hay escaneos este mes" cuando todos los puntos son 0
  (no confundir mes vacio con fallo). `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (27) — Selector de rango de fechas en el dashboard

- Barra "Desde / Hasta" (inputs date nativos) justo encima de las metric cards;
  por defecto primer y ultimo dia del mes actual; `max` = hoy; si "desde" supera a
  "hasta" (o viceversa) se sincronizan solos.
- Backend: `/api/stats/summary|daily-scans|campaign-scans` aceptan `?from=&to=`
  (ISO, inclusivos; por defecto mes en curso). La comparativa "vs X" usa ahora el
  periodo ANTERIOR de igual duracion (antes: mismo tramo del mes pasado) y la
  etiqueta del subtitulo muestra el rango (mes si coincide, "5 nov - 3 dic 2026" si no).
- `StatsApiService` pasa el rango; `loadStats()` centraliza las 3 llamadas y se
  re-ejecuta al cambiar fechas. La tabla/campanas top se relanzan juntas.
- IT nuevo `resumenConRangoExplicito`: `mvnw verify` 49/49; `ng build` OK; `ng test` 15/15. ✔

### 2026-11-19 (28) — Selector de rango: un solo campo, a la izquierda

- Sustituidos los dos inputs date por `app-date-range` (componente propio, alineado a
  la izquierda): un boton con la etiqueta del rango ("1 – 30 nov 2026") que abre un
  calendario; clic al dia inicial y clic al dia final (dos clics = rango, se ordenan
  solos). Header con navegacion de mes, pies con resumen del borrador y atajo
  "Este mes" (reset al mes actual). Dias futuros deshabilitados; cierre por clic
  exterior o Escape.
- Reutiliza el backend de `?from&to` ya existente (sin cambios). `formatRangeLabel()`
  exportada (la usa tambien el subtitulo de la grafica).
- El dashboard guarda el rango en una unica senal `dateRange`; `onRangeChange` vuelve
  a lanzar las 3 llamadas de stats. Quitado `FormsModule` del dashboard.
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (29) — Date-range: look de texto plano y emoji

- Trigger sin borde ni fondo (solo `primary-soft` al hover/abierto), peso normal,
  emoji 📅 a la izquierda. Calendario en tonos de paleta (teal `--color-primary` +
  `--color-primary-soft`): dia/hoy en texto, extremos del rango en negrita teal con
  subrayado grueso suave (sin pastillas solidas), rango interior en tint suave.
- `ng build` OK. ✔

### 2026-11-19 (30) — app-data-table: filtros + tabla + paginacion en un solo componente

- Nuevo `shared/components/data-table/data-table.component.ts` (`DataTableComponent<T>`):
  compone `app-list-filters` (buscador con debounce, orden, pestanas de estado) +
  `app-table-card` (estados) + `<table>` + paginacion. Bebe todo el estado de un
  `ListQueryState` pasado por input; la pagina solo aporta `rows`, `columns`,
  `total`, textos y una `<ng-template #rowCells let-row>` con sus `<td>`.
- `rowLink(row)` pinta la fila navegable (clase row-click + routerLink) y
  `trackBy` personalizable. Estados cargando/error/vacio y retry por dentro.
- `qr-list` y `campaign-list` refactorizadas: -~40 lineas de plantilla cada una;
  desaparece el duplication de la barra de filtros. Ojo: el contexto proyectado en
  ng-template llega `any` (strictTemplates off) -> helpers tipados `qrTypeLabel()`...
- `app-table-card`/`app-list-filters` siguen existiendo (los usa data-table por
  dentro; table-card vale tambien para tablas simples sin filtros, p. ej. detalle).
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (31) — data-table como una sola pieza visual

- `app-data-table` envuelve filtros + tabla en `.data-table-shell` (unica tarjeta:
  borde, radio, sombra, overflow hidden). `app-list-filters` y `app-table-card`
  ganan input `framed` (por defecto true, sinBreaking en detalle/dashboard):
  en modo bare pierden su marco y la barra de filtros solo marca la separacion con
  un borde inferior. Reglas nuevas: `.table-card.table-card-bare` (styles.scss) y
  `.toolbar-panel.toolbar-bare` (scss de list-filters).
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (32) — Perfil de campaña: tabnav QRs / Estadísticas

- `campaign-detail` con `ui-tabs` de secciones: "Códigos QR asociados" y
  "Estadísticas" (esta ultima muestra las metricas existentes; a conversar luego).
- Tabla de QRs asociados migrada a `app-data-table`: buscador de texto, selector de
  orden y paginacion van al SERVIDOR via nuevo
  `GET /api/campaigns/{id}/qrs/details?search=&page&size&sort` -> `Page<QrResponse>`
  (`QrService.listByIds` con el mismo criterio regex name/description; refactor
  `withSearch()` compartido). Frontend: `campaignApi.linkedQrsPage()`.
- Quitar/estado de campana relanzan la pagina actual (`list.retry()`).
- IT nuevo `detalleQrsAsociadosConBusquedaYOrden`: `mvnw verify` 50/50;
  `ng build` OK; `ng test` 15/15. ✔

### 2026-11-19 (33) — Tab Estadisticas del perfil de campana (diseno tipo dashboard)

- `GET /api/campaigns/{id}/stats?from=&to=` -> `CampaignStatsResponse` (StatsService.
  campaignStats): resumen (scans/unique/scansAllTime/activos) + serie diaria +
  grupos por dispositivo y pais (null -> unknown). `GET .../stats/export` devuelve
  la serie diaria en CSV (descarga con cookie de sesion).
- Pais aproximado por `Accept-Language` en el escaneo (ScanClassifier.
  countryFromAcceptLanguage: region del primer subtag o mapeo idioma->pais; sin
  GeoIP dedicado: REQ-MET-07) — sustituye al countryCode null fijo en RedirectService.
- Frontend, tab "Estadisticas": barra superior `[app-date-range · preset ▾]` +
  `↓ Exportar datos` (presets 7/30/90 dias/mes actual; por defecto ultimos 30);
  4 metric cards (Escaneos totales con "% de todos los escaneos", Visitantes unicos,
  Media diaria, QRs activos); tendencia full-width con app-line-chart; fila con
  **app-donut-chart** (nuevo, SVG puro con leyenda y % dominante al centro) y
  ubicacion con app-bar-chart (top 3 paises + Otros, sufijo %; nombres de pais via
  Intl.DisplayNames). BarItem gana `suffix` opcional.
- IT `estadisticasDeCampanaYExport`: `mvnw verify` 52/52; `ng build` OK; 15/15. ✔

### 2026-11-19 (34) — Perfil de QR con tabnav Informacion/Estadisticas

- `qr-detail` con `ui-tabs`: "Informacion del codigo" (panel destino, ahora a todo
  el ancho) y "Estadisticas" (misma vista que el perfil de campana; la 4a tarjeta
  aqui es "Bots detectados").
- Nuevo `GET /api/qr/{id}/stats?from&to` (`QrStatsResponse`: scans, unique,
  allTime, botScans, dailySeries, deviceTypes, countries; 404 si no es propio) y
  `.../stats/export` CSV (helper compartido `StatsService.toCsv`).
- Refactor DRY: la vista de estadisticas pasa a `app-stats-overview` (toolbar
  rango+presets+export, 4 metric cards parametrizables, tendencia, dona, ubicacion)
  y la logica de rango/derivados a `core/utils/stats-view.ts` (`StatsRangeState`,
  `statsTrendPoints/DeviceSlices/LocationItems/Number/DailyAverage/PercentOfAll`).
  `campaign-detail` reescrito sobre ellos; eliminada la duplicacion de scss.
- `mvnw verify` 52/52; `ng build` OK; `ng test` 15/15. ✔

### 2026-11-19 (35) — Pestana Informacion del QR redisenada

- Layout de dos columnas (`minmax(0,1fr) 320px`): a la izquierda "Destino y campana"
  (URL/Contenido, Enlace corto con Copiar, Campaina asociada + Fecha de creacion en
  dos columnas) con "Editar →" en la cabecera; debajo 2 metric cards ("Escaneos en
  <mes>" con tendencia ↑/↓ vs. mes anterior en verde/rojo y "Visitantes unicos") y
  el panel "Estado del codigo" (mensaje + Pausar/Reactivar, con confirmacion inline).
- Columna derecha "Tu codigo QR": subtitulo "Ultimos 30 dias · N" (usa qrStats),
  preview 220px, botones Descargar PNG/SVG (reutilizando `qr-thumb.download()` via
  `viewChild`) y nota de impresion SVG.
- Acciones de cabecera reducidas a "Eliminar" (Editar y Pausar/Reactiva se mudaron a
  sus paneles). `QrApiService.metrics(id, from?, to?)` acepta rango; las cards del mes
  reutilizan `/metrics` con from=1er dia del mes. Nuevos helpers `scansTrendText/Tone`.
- Se elimina el antiguo `qr-detail-grid` de 2 paneles metricas/info. `ng build` OK,
  `ng test` 15/15 (sin cambios de backend). ✔

### 2026-11-19 (36) — Disenador: sin tab Marco, sin classy, iconos SVG propios

- Eliminada la pestana "Marco" del disenador (creacion y edicion usan el mismo
  componente): el campo `frame` sigue en el modelo y `designFromConfig` lo respeta
  para disenos antiguos ya guardados.
- Quitadas "Classy" y "Classy suave" del menu de trama: `DOT_OPTIONS` solo ofrece
  las 3 con icono propio; validacion tolerante con `LEGACY_DOT_TYPES` para que los
  QRs guardados con classy sigan renderizando igual.
- Los botones de opcion usan ahora `public/assets/svg/{forma,bordes,borde_interno}`
  (nuevo campo `icon` en `DesignOption<T>`; antes cada opcion pintaba una mini-QR
  via qr-thumb, ahora `<img>` de 36px). Mapeo: square/rounded/dots→forma/,
  esquinas→bordes/cuadrados|circulo|cuadrado2, centro→borde_interno/cuadrados|circulo.
- Sobre `qr-border-plugin` (comentado con el usuario): es de pago con watermark en
  produccion; no encaja en proyecto self-hosted libre. Descartado.
- `ng build` OK, `ng test` 15/15. ✔

### 2026-11-19 (37) — Descarga en lote ZIP de la campana

- Boton "Descargar todos (ZIP)" en el tab de QRs del perfil de campana: genera
  PNG (512px) + SVG de CADA QR asociado (todas las paginas, no la visible) en el
  cliente con el mismo motor de la previsualizacion y empaqueta `png/` y `svg/` en
  `libreqr-{campana}.zip` (`getRawData`, sin renderizar en DOM).
- Nuevo `QrBatchDownloadService` (features/qr/services): nombres de fichero
  slug+unicos, contador generado/fallidos mostrado bajo el boton; `jszip` anadido
  como dependencia (MIT, compatible GPLv3). Boton deshabilitado con campana vacia
  o mientras genera.
- Decision de diseno: el ZIP se hace en front porque el backend no guarda binarios
  (politica "las imagenes se generan en cliente"); nada que desplegar aparte.
- `ng build` OK, `ng test` 15/15. ✔
