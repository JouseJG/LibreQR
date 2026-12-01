# LibreQR — Plan director

> Documento vivo. Cada sesión debe **leer este plan** al empezar, marcar el progreso y
> actualizarlo al terminar. El registro cronológico de acciones está en
> [`README.md`](./README.md). La fuente de requisitos es
> `LibreQRDocuDisenyoTecnico.pdf`.

## Reglas para cualquier sesión

1. Trabajar sobre las fases en orden; no saltar dependencias.
2. Java **21** / Spring Boot 4.x. Verificar con `./mvnw compile` tras cada cambio.
3. Toda acción relevante se documenta en el **Historial de acciones** de `README.md`.
4. Actualizar los checkboxes de este plan al avanzar.
5. No introducir dependencias sin justificarlas en el historial.
6. Respetar los requisitos numerados (`REQ-QR-*`, `REQ-CAM-*`, `REQ-MET-*`).

---

## Fase 0 — Preparación  ✔

- [x] Estructura base de paquetes Spring Boot (`config`, `controller`, `service`,
      `repository`, `document`, `dto`, `mapper`, `exception`, `security`, `util`).
- [x] `PLAN.md` + registro en `README.md`.
- [x] Compila en Java 21.

## Fase 1 — Persistencia y arranque

- [x] Conexión a MongoDB (solo conexión, sin consultas/mapeo). Spring Boot 4.x usa
      `spring.mongodb.uri` (no `spring.data.mongodb.*`). Parametrizada con `MONGO_URI`.
- [x] Orquestación con **Docker Compose** (raíz): Mongo + backend, volumen persistente
      `mongo-data`, healthchecks y `depends_on: service_healthy`. Ver `.env.example`.
- [x] `backend/Dockerfile` multi-stage (build Maven/JDK21 → JRE21 + curl).
- [x] **Inicialización idempotente** de colecciones al arrancar
      (`MongoCollectionInitializer`): crea las que faltan, no borra/duplica, y si Mongo no
      está el servicio **no** queda listo. Usuario de app creado por init-script de Mongo.
- [x] **MongoTemplate** ("mongo connect"): se usa el **autoconfigurado** de Spring Boot
      (no se define un `@Bean` propio, era redundante). Test de humo `MongoConnectionIT`.
- [x] Definir los `@Document` según el diagrama de BD (`document/`: User, Campaign,
      QrCode, CampaignQr, ScanEvent + enums QrType, QrStatus). Colecciones en plural;
      `json→Map`, `uuid→UUID`, `timestamp→Instant`. Persistencia en **camelCase** (sin
      `@Field`); el diagrama se pasa a camelCase. `spring.mongodb.representation.uuid=standard`.
- [x] Repositorios Spring Data MongoDB (`repository/`: 5 interfaces `*Repository` con CRUD
      + `Page`/`Pageable` en campañas y QRs por owner, filtros por tipo/estado, búsqueda por
      slug, y relaciones campaña-QR). Test `RepositorySmokeIT` en verde.
- [ ] Índices (se añaden al definir los documentos; `auto-index-creation` desactivado a
      propósito, se gestionarán explícitamente).

## Fase 2 — Seguridad y usuarios

**Decisión 2026-11-13**: autenticación **cookie-servidor** (sesión con `libreqr_sid`) +
**API keys** (`Authorization: Bearer lqr_...`) para integraciones. El frontend usa la
cookie de sesión; sustituye al header provisional `X-User-Id`.

- [x] Colecciones `sessions` y `api_keys` + documentos (`Session`, `ApiKey`) y repos.
      Solo se guardan hashes SHA-256 (token/key), nunca el valor en claro.
- [x] `POST /api/keys` (crear, valor visible una vez), `GET /api/keys` (solo prefijo),
      `DELETE /api/keys/{id}` (revocar). Protegidos por sesión.
- [x] `ApiAuthFilter`: `/api/**` exige sesión o Bearer; **401** sin credenciales;
      `/r/{slug}`, `/actuator/health` y `/api/auth/*` públicos.
- [x] Controladores migrados a `@CurrentUser`/`AuthenticatedUser` (identidad resuelta en
      backend). `X-User-Id` solo con `libreqr.dev.allow-header-owner=true` (tests).
- [x] Registro/login/logout (`AuthController`, cookie HttpOnly SameSite=Lax 14 días);
      usuarios en `users` con `UserAccount` (email único, salt + SHA-256, rol).
- [ ] Contraseñas con bcrypt/argon2 (hoy SHA-256 + salt; anotado como mejora).
- [ ] Registro **por invitación** (hoy abierto con `libreqr.registration.open=true`;
      crear colección `invitations` y su validación).
- [ ] Uso real de roles `ADMIN`/`USER` en los permisos por operación.
- [ ] Retiro del modo dev `X-User-Id` cuando los E2E migren a login real.

## Fase 3 — Gestión de QRs  (REQ-QR-01..10)

> La UI de estas funciones la cubre el **frontend (Fase 6)**; el backend debe exponer lo
> que necesite para representarlas.

- [x] Tipos: Web link, Text, E-mail, Wi-Fi (validación de contenido, REQ-QR-02).
- [x] Nombre + descripción opcional.
- [x] QR dinámico con **slug** de redirección (editar destino sin regenerar imagen).
- [x] QR estático: el backend marca `editable=false` (REQ-QR-08); el aviso de "nueva
      imagen" lo muestra el frontend.
- [x] Desactivar / eliminar (borrado lógico; la confirmación es del frontend).
- [ ] **Backend**: endpoint de generación/descarga de imagen **PNG/JPG** (REQ-QR-05) con
      personalización (marco, forma, logo → `designConfig`, REQ-QR-06).
- [ ] **Backend**: almacenamiento en **MinIO** por clave de almacenamiento (no URL en BD).

## Fase 4 — Campañas  (REQ-CAM-01..05)

- [x] Crear campaña (nombre + descripción opcional).
- [x] Añadir QRs existentes a la campaña (crear QRs desde la campaña: se cubre creando
      el QR y asociándolo; endpoint propio si se pide).
- [x] Consultar campaña y sus QRs (paginación igual que QRs).
- [x] Métricas agregadas (visitantes únicos = hashes distintos entre TODOS los QRs, no suma).
      Quitar QR de campaña no elimina el QR (REQ-CAM-05).

## Fase 5 — Escaneo y métricas  (REQ-MET-01..09)

> Criterio 2026-11-13: el frontend representa; el backend debe **recopilar y exponer** los
> datos correctos (incluidos los agregados que hoy calcularía el cliente).

- [x] Registrar evento de escaneo antes de redirigir (`GET /r/{slug}`): fecha/hora,
      dispositivo, OS, navegador. País: null hasta haber geoip (REQ-MET-07: no inventar).
- [x] Clasificación **bot / no bot** (aproximada por user-agent, `ScanClassifier`);
      bots registrados y contados aparte.
- [x] Cookie de 1ª parte (`libreqr_vid`) con id aleatorio; en el evento se guarda el
      **HMAC-SHA-256** (`visitorKeyHash`), nunca el original (`VisitorKeyService`).
      Pendiente fijar secreto de servidor en producción (ver README).
- [x] Métricas por QR y por campaña (`MetricsService` + endpoints `/metrics`).
- [x] Comparación de periodos; distinguir "visitas" de "visitantes únicos estimados"
      (`totalScans`/`humanScans` vs `uniqueVisitors`, REQ-MET-02/05).
- [x] Estados vacíos claros y datos no disponibles sin inventar (REQ-MET-07/09).
- [ ] **Backend**: agrupación configurable `group=day|week|month` que devuelva
      `buckets: [{key, scans}]` para que el frontend pinte la serie sin calcular (REQ-MET-06).
- [ ] **Backend**: `totalScans` = todos los eventos (bots incluidos) y semántica de cada
      campo documentada en el DTO (hoy `totalScans` excluye bots y confunde al cliente).
- [ ] **Backend**: distribución por **país/región** (decidir fuente: header `CF-IPCountry`,
      MaxMind, o proxy inverso). Sin fuente fiable, seguir null (REQ-MET-07).

## Fase 6 — Frontend Angular

- [x] Arquitectura interna: estructura `core` / `shared` / `features` (qr, campaign,
      dashboard), rutas **lazy** por feature, modelos tipados (`QrItem`, `Campaign`),
      `LibreQrService` con `signal`/`computed`, `OnPush` + señales en todos los componentes
      y estilos **por componente** (tokens en `src/styles/_tokens.scss`). Verificado con
      `ng build` (chunks lazy) y `ng test` (9/9).
- [x] Tablas con paginación: `app-pagination` propio (sin librería externa) + utilidades
      puras en `core/utils/pagination.ts`; interfaz `page/pageSize/total` preparada para la
      paginación servidor (`Page` de Spring). El filtro "Estado" duplicado de campañas fue
      eliminado (las pestañas del nav son la única fuente de estado).
- [x] Consumir la API: `QrApiService`/`CampaignApiService`/`AuthService` con `HttpClient` +
      autenticación de la Fase 2 (cookie de sesión; interceptor 401 → login, guard de rutas y
      páginas de login/registro). Paginación y orden ya van al **servidor** (`?page&size&sort`
      + `app-pagination`). Se eliminaron de las listas el buscador y las pestañas de estado:
      la API aún no admite filtro por texto/estado. Pendiente cuando el backend los exponga.
- [x] Backend: filtros de búsqueda por nombre/descripción (`?search=`) y por estado
      (`?status=`) en `GET /api/qr` y `GET /api/campaigns`, más `POST /api/qr/scan-counts`
      (conteo por lotes). El frontend restauró buscador (con debounce), pestañas de estado
      y columna de escaneos — el filtrado/orden/paginación se hacen siempre en el servidor.
- [x] Regla de asignación obligatoria: todo QR nace en una campaña (`campaignId` requerido
      en `QrUpsertRequest`, 400 si falta, 409 si la campaña no está activa) y un QR solo
      puede pertenecer a una campaña. **Cascado simétrico**: al pausar/finalizar una campaña
      sus QRs quedan inactivos; al reactivarla vuelven a activarse. `PATCH /api/qr/{id}/reactivate`
      permite además reactivar un QR desactivado a mano (409 si su campaña no está activa) y
      el frontend tiene botón "Reactivar" en la ficha del QR. Columnas/badges de campaña y
      estado en las listas.
- [ ] **Internacionalización**: valencià, castellà, inglés.
- [ ] Accesibilidad (teclado + tecnologías de asistencia) y respeto de la paleta/mocks.

## Fase 7 — Infraestructura y calidad

- [x] `docker-compose.yml` (Mongo + backend) + variables documentadas. Pendiente: frontend y
      MinIO cuando existan.
- [x] Pruebas automatizadas de QRs, campañas, redirección y métricas (`*IT` con failsafe;
      `./mvnw verify`). Pendientes: pruebas de permisos (con la Fase 2).
- [ ] Documentación de instalación, configuración, backups y actualización.

---

## Decisiones pendientes (definir antes de implementar)

- [x] Comportamiento al escanear un QR desactivado (REQ-QR-09): **410 + página informativa**;
      el escaneo igualmente se registra.
- [ ] Efecto de eliminar un QR sobre métricas y campañas (REQ-QR-10). Hoy: borrado lógico,
      eventos y relaciones se conservan.
- [x] Quitar QR de campaña (REQ-CAM-05): elimina solo la relación; el QR sobrevive.
- [ ] Duración de la cookie (hoy ~398 días) y política de retención de eventos.
- [ ] Alcance de permisos del admin sobre recursos de otros usuarios.
- [ ] Disponibilidad pública de las imágenes en MinIO.
- [ ] Secreto `libreqr.visitor.secret` en producción (sin él los hashes de visitante no son
      comparables entre reinicios).
