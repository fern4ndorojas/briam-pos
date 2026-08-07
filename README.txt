BRIAM POS V3 REAL
=================

Esta versión fue modificada directamente sobre el proyecto BRIAM POS V2 que ya funcionaba en tu PC.

NOVEDADES
- Caja POS con productos, cantidades, carrito y total automático.
- Pago por EFECTIVO, YAPE o PLIN.
- Cada venta se guarda en MySQL.
- Ticket inmediato después de cobrar.
- Botón para imprimir ticket.
- Dashboard del día: total vendido, pedidos, producto más vendido y últimas ventas.
- Historial de las últimas 100 ventas con buscador.
- Cierre del día, PDF y Gmail conservados.
- Login con mostrar/ocultar contraseña y recordar usuario.
- Hora y fecha en vivo.

IMPORTANTE: EL ZIP NO INCLUYE TU ARCHIVO .env POR SEGURIDAD.
Copia el archivo .env de tu proyecto V2 anterior y pégalo dentro de:
  briam-backend\.env

PRIMERA INSTALACIÓN
1) Abre una terminal en briam-backend
   npm install
   npm run dev

2) Abre otra terminal en briam-frontend
   npm install
   npm start

3) Abre en Chrome:
   http://localhost:4200

Si npm del frontend muestra conflicto, borra package-lock.json si existe y vuelve a ejecutar npm install.
Esta V3 ya usa versiones Angular alineadas para evitar el conflicto anterior.

LOGIN POR DEFECTO
Usuario: admin
Contraseña: la definida en ADMIN_PASSWORD de tu .env. Si nunca la cambiaste: Briam2026!

NOTA
Para Gmail debes completar GMAIL_USER, GMAIL_APP_PASSWORD y REPORT_EMAIL en el .env.
