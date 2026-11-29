# CuseSoft Store

Tienda de productos digitales con catálogo, cuentas por correo o Google, carrito, pago por Yape y entrega por correo.

- **Frontend:** HTML, CSS y JavaScript sin frameworks; tienda y panel administrativo responsive, con tema claro y oscuro.
- **Backend:** Node.js 22 o superior, Express 5 y API HTTPS de Resend.
- **Supabase:** usuarios, roles y catálogo mediante API REST con fetch nativo, sin SDK. Portadas en Supabase Storage.
- **Persistencia:** pedidos, usuarios, catálogo y configuración en Supabase. Los archivos nuevos se guardan en Storage privado; server/files/ conserva únicamente archivos heredados. Los usuarios y la configuración de tienda se guardan en Supabase; los OTP y la caché de usuarios viven en memoria.
- **Moneda:** soles peruanos (PEN).

## Instalación

Requisitos: Node.js 22 o superior, npm y un proyecto Supabase. Google y Resend son opcionales en desarrollo para sus respectivos flujos.

~~~powershell
npm.cmd ci
Copy-Item .env.example .env
npm.cmd run assets
~~~

Antes de arrancar, configura el .env y prepara las tablas de Supabase. Ejecuta en su SQL Editor, en este orden:

1. supabase/schema.sql: tablas, índices y permisos del backend.
2. supabase/migrations/20261128_product_covers_storage.sql: columna cover_path y bucket de portadas.
3. Opcional: supabase/seed.sql para los datos de demostración; revisa su contenido antes de aplicarlo en un proyecto con datos reales.

~~~powershell
npm.cmd start
# Desarrollo con recarga del servidor:
npm.cmd run dev
~~~

Abre [la tienda local](http://localhost:3000) y el panel en /admin. En PowerShell, usa npm.cmd si la política de ejecución bloquea npm.ps1.

npm run assets genera portadas SVG y PDF de demostración. No lo uses para sobrescribir archivos reales. Al arrancar, el catálogo local de ejemplo se importa únicamente si public.products está vacío. Después, los cambios del catálogo se guardan en Supabase.

## Configuración del servidor

Copia únicamente los nombres de variables de .env.example; guarda los valores reales en .env o en las variables del proveedor de hosting. Reinicia el servidor al cambiarlos.

| Variable | Uso |
| --- | --- |
| PORT / HOST | Puerto e interfaz; por defecto 3000 y 127.0.0.1. En hosting configura la interfaz que corresponda. |
| APP_URL | URL pública real de la tienda, usada en los enlaces de descarga. |
| NODE_ENV | development o production. |
| SUPABASE_URL | URL HTTPS del proyecto Supabase. |
| SUPABASE_SECRET_KEY | Clave secreta del proyecto, exclusivamente para el backend. También se admite SUPABASE_SERVICE_ROLE_KEY heredada. |
| SUPABASE_COVERS_BUCKET | Bucket de portadas; por defecto product-covers. Usa el mismo nombre en la configuración y en las políticas de Storage. |
| GOOGLE_CLIENT_ID | ID del cliente web de Google; opcional. |
| RESEND_API_KEY | Clave de envío de Resend, solo en el servidor. |
| MAIL_REPLY_TO | Buzón real opcional para recibir respuestas. |
| MAIL_FROM | Remitente autorizado por el proveedor de correo. |
| SESSION_SECRET | Secreto largo para firmar sesiones y descargas. En local puede generarse automáticamente; en producción configura un valor estable. |
| STORE_NAME / SUPPORT_EMAIL | Nombre de tienda y correo de soporte. |
| YAPE_NAME / YAPE_PHONE / YAPE_QR_IMAGE | Titular, teléfono y QR oficial opcional. |
| REQUIRE_MANUAL_APPROVAL | true para revisar los pagos antes de entregar los archivos. |
| ADMIN_USER / ADMIN_PASSWORD | Acceso administrativo configurado en el servidor. Usa valores propios y seguros en producción. |
| ADMIN_TOKEN | Acceso alternativo del panel; configura un secreto fuerte si lo utilizas. |
| OTP_TTL_MINUTES / OTP_RESEND_SECONDS | Vigencia y espera entre códigos. |
| DEV_EXPOSE_OTP | Mantén false en producción. |

La clave publicable de Supabase no sustituye a la secreta para las operaciones privilegiadas del backend. Nunca envíes la clave secreta al navegador.

## Usuarios y permisos

Google Sign-In valida la credencial en el servidor y guarda o consulta la cuenta en public.users mediante REST. El registro por contraseña y los cambios de perfil y roles también utilizan Supabase. Las contraseñas se guardan como hashes con salt.

La sesión usa una cookie firmada HttpOnly y SameSite=Lax; se consulta el usuario en Supabase para comprobar sus permisos. El rol admin permite gestionar la tienda. ADMIN_USER también identifica al administrador principal definido por el servidor.

Estas cuentas pertenecen a public.users: no aparecen automáticamente en Authentication → Users, porque el proyecto usa su propio flujo de autenticación. Las opciones de confirmación de correo de Supabase Auth no controlan este flujo.

Al arrancar, cualquier cuenta del archivo local heredado se migra antes de retirar su copia del disco. Si Supabase falla, el arranque no debe continuar como si la migración hubiera terminado.

Para Google, crea un cliente OAuth de tipo aplicación web en Google Cloud, configura los orígenes autorizados del entorno local y del dominio real y asigna GOOGLE_CLIENT_ID. No se necesita habilitar Supabase Auth para este flujo.

## Catálogo, portadas y archivos

El administrador puede crear y editar productos desde el panel integrado o /admin. El formulario incluye información, precios, portada, entrega y publicación.

- public.products guarda el catálogo, cover guarda la URL de la portada y cover_path identifica el objeto en Storage.
- El bucket product-covers permite lectura pública de las portadas. Las escrituras se realizan desde rutas del backend protegidas para administradores.
- Las portadas admiten JPEG, PNG y WebP hasta 5 MB. Extensión, tipo declarado y firma del contenido deben coincidir: renombrar un WebP a .jpg no lo convierte.
- El formulario muestra una vista previa de altura limitada. La ficha completa muestra la imagen centrada y sin recortes, con tamaños adaptados a móvil.
- Los archivos digitales de pago permanecen en server/files/. Nunca los subas al bucket público de portadas.
- Para entregar un producto, su fileName debe coincidir con un archivo existente en server/files/.
- Los enlaces de descarga están firmados, vencen a los siete días y requieren un pedido pagado.

## Pagos y correos

El comprador inicia sesión, crea un pedido y paga por Yape. El número de operación lo declara el comprador: el proyecto no verifica el pago con una API bancaria. Para cobros reales, configura REQUIRE_MANUAL_APPROVAL=true y revisa los pagos antes de aprobarlos.

Los correos se envían mediante la API HTTPS de Resend con fetch nativo, sin SMTP. En compras se incluyen enlaces de descarga y, cuando esté configurado, el tutorial.

En desarrollo sin Resend, los correos se escriben en server/data/outbox para pruebas y el código OTP puede mostrarse en pantalla. No publiques esa bandeja ni expongas OTP en producción. Los OTP en memoria se pierden al reiniciar el proceso.

## Estructura

~~~text
server/
  index.js           Rutas HTTP, permisos y arranque
  config.js          Variables del servidor
  auth.js            Google, contraseña, OTP y sesiones
  supabase.js        API REST de usuarios, catálogo y Storage
  models/db.js       Caché de usuarios, migración y pedidos locales
  products.js        Catálogo y gestión de portadas
  orders.js          Pedidos, pagos y descargas
  models/settings.js Configuración de tienda
  mailer.js          API de Resend y bandeja de desarrollo
  data/products.json Catálogo de ejemplo para inicializar Supabase
  files/             Descargables privados, fuera de Git
public/
  index.html         Tienda y panel integrado
  admin.html         Panel independiente
  js/admin-core.js   Lógica compartida del panel
  css/               Estilos
supabase/
  schema.sql
  seed.sql
  migrations/
scripts/make-assets.mjs
.env.example
~~~

## Preparación para Git y despliegue

.gitignore excluye .env y sus variantes privadas, dependencias, pedidos, configuración local de tienda, correos, secreto de sesión, descargables, certificados privados y las carpetas dist/ y output/. .env.example contiene solo ejemplos y campos vacíos para los secretos.

No publiques exportaciones de usuarios, volcados de la base de datos, claves, archivos comprados ni copias de producción. Las portadas públicas y las URL públicas no son credenciales, pero revisa que el catálogo de ejemplo no incluya información que prefieras mantener privada.

Antes de hacer commit:

~~~powershell
git status --short
git diff --check
git diff --cached --stat
npm.cmd audit
~~~

Ignorar un archivo no lo retira si Git ya lo estaba siguiendo. Revisa también el contenido staged antes del push. Si una clave fue publicada antes, revócala y reemplázala: añadirla a .gitignore no la elimina del historial.

En producción configura HTTPS, secretos propios y Resend; aplica los scripts SQL y conserva almacenamiento persistente para los pedidos, ajustes y descargables locales. Publicar el código no despliega automáticamente el servidor ni crea las tablas.

## Problemas frecuentes

- **El servidor no arranca:** comprueba las variables de Supabase, las tablas y la conexión; revisa también que el puerto esté disponible.
- **El usuario no aparece en Authentication:** consulta public.users en Table Editor; el login actual no usa Supabase Auth.
- **No aparece el permiso de administrador:** revisa role en public.users y vuelve a iniciar sesión.
- **Error de portada:** comprueba el formato real del archivo, el máximo de 5 MB y que la migración de Storage esté aplicada.
- **La imagen se ve igual tras cambiar estilos:** recarga con Ctrl + F5.
- **No llega el correo:** revisa Resend, remitente autorizado, límites del proveedor y spam. En local sin Resend, consulta la bandeja de desarrollo.
- **Enlaces con otro dominio:** corrige APP_URL y reinicia.

## Limitaciones actuales

Los usuarios, pedidos, catálogo y configuración están en Supabase. La caché y los OTP usan memoria del proceso; el despliegue actual está pensado para una instancia. Los archivos de demostración no sustituyen al contenido real y la confirmación de Yape requiere revisión manual para verificar el cobro.

## Docker, distribución portable y SEO

El repositorio incluye Dockerfile, docker-compose.yml y los lanzadores iniciar.bat, iniciar-dev.bat e iniciar.sh. Configura las credenciales de Supabase y Resend en el entorno de destino; no distribuyas tu .env real. Revisa los volúmenes de docker-compose.yml para conservar pedidos, ajustes y descargables.

El comando npm.cmd run pack:portable genera la distribución en dist/, excluida de Git. Configura un .env propio al instalarla. Los scripts SQL de supabase/ deben estar disponibles para preparar el proyecto remoto.

Las rutas /producto/:id, /sitemap.xml y /robots.txt conservan las páginas de producto renderizadas con EJS y los metadatos SEO, usando el catálogo de Supabase.

### Sesiones en Vercel

Configura SESSION_SECRET como una variable privada de al menos 32 caracteres, igual para todas las instancias del mismo entorno. El servidor rechaza arrancar en producción si falta. Tras cambiarla, haz un nuevo deployment y vuelve a iniciar sesión: las cookies anteriores dejan de ser válidas. No guardes el valor en Git.

El almacenamiento local de pedidos, ajustes y archivos no es persistente entre instancias de Vercel; para operar la tienda en ese entorno hace falta migrar también esos datos a almacenamiento persistente.

### Productos destacados

La selección de la portada se guarda en public.store_settings.featured_ids. Puedes elegir entre cero y seis productos: se muestran todos los seleccionados que estén activos, con espacio adaptable para una o varias tarjetas. Al desmarcar todos se oculta el bloque sin recuperar productos por defecto. Guarda la configuración desde el panel. Los cambios se comparten entre instancias de Vercel.

## Entrega privada, comprobantes y videos

Ejecuta supabase/migrations/20261128_private_delivery.sql después de las migraciones anteriores. Crea los buckets privados product-files (50 MB por archivo) y payment-receipts (5 MB), y añade metadatos de entrega y comprobantes. No les agregues políticas públicas.

El panel sube los archivos directamente a Storage con autorización temporal emitida por el backend administrador; Vercel no recibe los bytes. Los ZIP se verifican por firma básica de archivo; esto no es un análisis antivirus ni una validación del contenido del software. Guarda el producto después de subir para asociar el archivo. Los archivos subidos sin guardar el producto quedan privados y pueden retirarse desde Storage si ya no se necesitan.

El comprador adjunta una imagen o PDF del comprobante y el código de operación. El pedido pasa a verificación; el administrador usa Ver comprobante y aprueba o rechaza. Subir una captura no verifica el pago bancario automáticamente. Las descargas solo se emiten para productos incluidos en pedidos pagados, mediante enlaces temporales de Storage. Los archivos no se sirven como públicos.

Los pedidos y sus líneas se conservan juntos en orders.items_snapshot, evitando escrituras parciales al crear la compra. Los registros heredados de order_items continúan siendo legibles. Las actualizaciones de estado comprueban el estado anterior en la base de datos. Los pedidos locales heredados se migran al arrancar.

Los enlaces HTTPS de YouTube y Vimeo se reproducen dentro de Mis compras y del pago confirmado. También se admiten MP4/WebM HTTPS con reproductor nativo. Si el proveedor impide incrustar su video, debe corregirse en el proveedor. No alojes MP4 privados en el bucket público de portadas. Los videos externos no incorporan DRM.

Pruebas: node --test tests/private-delivery.test.mjs. La prueba usa datos simulados y HTTP local; no envía correos ni modifica pagos reales.


## Activación en Vercel y Resend

1. En Resend agrega `cusesoft.net.pe` en Domains y copia exactamente los registros DNS indicados al proveedor que administra los DNS. Espera a que Resend muestre Verified. La conexión web en Vercel y la verificación de correo son pasos distintos.
2. Crea una API key con permiso de envío para ese dominio. Guárdala directamente en Vercel; no la publiques ni la pegues en un chat.
3. En Vercel → proyecto → Settings → Environment Variables, configura para Production:

| Variable | Valor |
| --- | --- |
| APP_URL | https://cusesoft.net.pe |
| RESEND_API_KEY | La clave privada creada en Resend |
| MAIL_FROM | CuseSoft <no-reply@cusesoft.net.pe> |
| MAIL_REPLY_TO | Opcional: un buzón que realmente uses para soporte |
| NODE_ENV | production |
| DEV_EXPOSE_OTP | false |
| SESSION_SECRET | Mantener el secreto estable existente de al menos 32 caracteres |

Conserva las variables existentes de Supabase, Google, pagos y administración. No hacen falta variables SMTP. Redespliega para aplicar el código y las variables. Usa claves de prueba separadas si habilitas correo en Preview.

En producción, sin Resend configurado el envío falla explícitamente; no se guardan correos de prueba ni se muestran OTP. Una respuesta aceptada por Resend no confirma recepción en la bandeja: revisa su panel y realiza una prueba de acceso y una compra aprobada antes de dar el envío por validado.

## SEO y publicación

La portada genera canonical, Open Graph y datos estructurados Organization, WebSite e ItemList desde APP_URL. Las fichas tienen metadatos propios y Product/Offer con precio en PEN. No se publican valoraciones automáticas del catálogo como reseñas verificadas. El sitemap incluye únicamente productos activos y no inventa fechas de actualización. Las páginas inexistentes responden 404 y administración/API usan noindex.

Después del despliegue comprueba `/robots.txt`, `/sitemap.xml` y una ficha `/producto/ID`. Verifica el dominio en Google Search Console, envía `https://cusesoft.net.pe/sitemap.xml` y valida una ficha en Rich Results Test. Estas acciones externas quedan pendientes; preparar metadatos no garantiza indexación ni posiciones.

Referencias: https://resend.com/docs/api-reference/emails/send-email y https://developers.google.com/search/docs/appearance/structured-data/product-snippet


## Verificación de registro y recuperación de contraseña

Antes de desplegar este flujo, ejecuta `supabase/migrations/20261129_email_challenges.sql` en Supabase → SQL Editor. La tabla es privada y solo la clave de servidor puede leerla. Los códigos y las contraseñas se almacenan como hashes; el navegador nunca recibe los datos de registro pendientes. No se usa Supabase Auth ni su pantalla de plantillas: los correos salen por Resend.

- Crear cuenta con contraseña devuelve un desafío; no crea el usuario ni inicia sesión hasta verificar el código recibido por correo.
- Los códigos duran OTP_TTL_MINUTES (10 por defecto), tienen límite de intentos y solicitudes, y quedan guardados en Supabase para funcionar entre instancias de Vercel. Reenviar invalida el código anterior.
- Olvidé mi contraseña envía un código únicamente a cuentas que ya tienen contraseña. La respuesta no revela si una cuenta existe. Las cuentas que usan solo Google deben continuar con Google.
- Tras recuperar la contraseña se debe iniciar sesión de nuevo. La contraseña anterior y las sesiones anteriores de esa cuenta dejan de funcionar. Las sesiones de cuentas con contraseña emitidas antes de este despliegue también requerirán iniciar sesión otra vez.
- Los usuarios ya registrados se conservan. La verificación obligatoria se aplica a los registros nuevos.

Después de aplicar SQL y desplegar, prueba con un correo tuyo: registro → código → acceso; cerrar sesión → Olvidé mi contraseña → código y nueva contraseña → acceso. Comprueba en Resend la entrega de ambos mensajes. Las pruebas automatizadas usan un proveedor simulado y no envían correos reales.


### Agregar contraseña a una cuenta de Google

En Mi cuenta, las cuentas sin contraseña muestran Enviar código para crear contraseña. Se requiere una sesión válida, un código enviado al correo de esa misma cuenta y una contraseña confirmada. Se reutiliza email_challenges; no se necesita una migración adicional. El correo del destinatario se toma de la sesión, no del formulario. El código no permite cambiar la contraseña de otra cuenta ni puede usarse desde la recuperación anónima. Después de guardar se renueva la sesión y se conserva el proveedor Google, el rol y el ID de usuario. Una cuenta que ya tiene contraseña usa la recuperación para restablecerla.
