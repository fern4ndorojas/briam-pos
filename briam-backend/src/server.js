import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPORT_DIR = path.join(__dirname, '..', 'reports');
fs.mkdirSync(REPORT_DIR, { recursive: true });

// Módulo 6: soporte para MySQL en la nube (por ejemplo Aiven).
// Si DB_SSL=true, la conexión usa TLS. Si DB_CA_BASE64 está presente,
// se verifica el certificado con la CA suministrada por el proveedor.
function dbSslOptions() {
  if (String(process.env.DB_SSL || '').toLowerCase() !== 'true') return undefined;
  const caBase64 = String(process.env.DB_CA_BASE64 || '').trim();
  if (caBase64) {
    return {
      ca: Buffer.from(caBase64, 'base64').toString('utf8'),
      rejectUnauthorized: true
    };
  }
  return { rejectUnauthorized: false };
}

const app = express();
app.use(cors());
app.use(express.json());

const cfg = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  db: process.env.DB_NAME || 'briam_pos'
};
let pool;

async function initDB() {
  const conn = await mysql.createConnection({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, ssl: dbSslOptions() });
  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${cfg.db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await conn.end();
  pool = mysql.createPool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.db, ssl: dbSslOptions(), waitForConnections:true, connectionLimit:10, decimalNumbers:true });

  await pool.query(`CREATE TABLE IF NOT EXISTS usuarios (
    id INT AUTO_INCREMENT PRIMARY KEY, nombre VARCHAR(100) NOT NULL, usuario VARCHAR(50) NOT NULL UNIQUE,
    password VARCHAR(255) NOT NULL, rol ENUM('ADMIN','CAJERO') NOT NULL DEFAULT 'CAJERO', activo BOOLEAN NOT NULL DEFAULT TRUE,
    fecha_creacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS categorias (
    id INT AUTO_INCREMENT PRIMARY KEY, nombre VARCHAR(100) NOT NULL UNIQUE, activo BOOLEAN NOT NULL DEFAULT TRUE)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS productos (
    id INT AUTO_INCREMENT PRIMARY KEY, nombre VARCHAR(150) NOT NULL, categoria_id INT NOT NULL, precio DECIMAL(10,2) NOT NULL,
    activo BOOLEAN NOT NULL DEFAULT TRUE, fecha_creacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_prod_cat FOREIGN KEY (categoria_id) REFERENCES categorias(id))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ventas (
    id INT AUTO_INCREMENT PRIMARY KEY, numero_ticket VARCHAR(30) NOT NULL UNIQUE, usuario_id INT NOT NULL,
    fecha_hora DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, metodo_pago ENUM('EFECTIVO','YAPE','PLIN') NOT NULL,
    total DECIMAL(10,2) NOT NULL, estado ENUM('COMPLETADA','ANULADA') NOT NULL DEFAULT 'COMPLETADA',
    CONSTRAINT fk_venta_user FOREIGN KEY (usuario_id) REFERENCES usuarios(id))`);

  // Módulo 2: cada venta queda asociada a Mesa 1, Mesa 2 o Para llevar.
  // La migración es segura para bases existentes del Módulo 1.
  const [tipoPedidoCols] = await pool.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA=? AND TABLE_NAME='ventas' AND COLUMN_NAME='tipo_pedido'`,
    [cfg.db]
  );
  if (!tipoPedidoCols.length) {
    await pool.query(`ALTER TABLE ventas ADD COLUMN tipo_pedido ENUM('MESA_1','MESA_2','PARA_LLEVAR') NOT NULL DEFAULT 'PARA_LLEVAR' AFTER usuario_id`);
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS detalle_venta (
    id INT AUTO_INCREMENT PRIMARY KEY, venta_id INT NOT NULL, producto_id INT NOT NULL, cantidad INT NOT NULL,
    precio_unitario DECIMAL(10,2) NOT NULL, subtotal DECIMAL(10,2) NOT NULL,
    CONSTRAINT fk_det_venta FOREIGN KEY (venta_id) REFERENCES ventas(id),
    CONSTRAINT fk_det_prod FOREIGN KEY (producto_id) REFERENCES productos(id))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS cierres_caja (
    id INT AUTO_INCREMENT PRIMARY KEY, fecha DATE NOT NULL UNIQUE, fecha_cierre DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    usuario_id INT NOT NULL, cantidad_ventas INT NOT NULL DEFAULT 0, total_efectivo DECIMAL(10,2) NOT NULL DEFAULT 0,
    total_yape DECIMAL(10,2) NOT NULL DEFAULT 0, total_plin DECIMAL(10,2) NOT NULL DEFAULT 0,
    total_general DECIMAL(10,2) NOT NULL DEFAULT 0, correo_destino VARCHAR(255) NULL,
    correo_enviado BOOLEAN NOT NULL DEFAULT FALSE, pdf_nombre VARCHAR(255) NULL,
    CONSTRAINT fk_cierre_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios(id))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS auditoria (
    id INT AUTO_INCREMENT PRIMARY KEY, usuario_id INT NULL, accion VARCHAR(60) NOT NULL, detalle VARCHAR(255) NULL,
    fecha_hora DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_auditoria_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios(id))`);

  const cats = ['Broaster','Mollejitas','Alitas Acevichadas','Caldos','Salchipapas','Hamburguesas','Gaseosas'];
  for (const c of cats) await pool.query('INSERT IGNORE INTO categorias(nombre) VALUES (?)',[c]);
  const [catRows] = await pool.query('SELECT id,nombre FROM categorias');
  const id = Object.fromEntries(catRows.map(r => [r.nombre, r.id]));
  const products = [
    ['Ala','Broaster',10],
    ['Pierna','Broaster',11],
    ['Encuentro','Broaster',12],
    ['Pecho','Broaster',13],
    ['Adicional de presa','Broaster',3],

    ['Mollejita Broaster','Mollejitas',10],
    ['Alitas Acevichadas','Alitas Acevichadas',15],
    ['Caldo de Gallina','Caldos',10],

    ['Salchipapa Clásica','Salchipapas',8],
    ['Salchipapa con Huevo','Salchipapas',10],

    ['Hamburguesa Clásica','Hamburguesas',7],
    ['Hamburguesa Royal','Hamburguesas',10],
    ['Hamburguesa Doble Carne','Hamburguesas',10],

    ['Coca-Cola 600 ml','Gaseosas',3.5],
    ['Coca-Cola 1 L','Gaseosas',4.5],
    ['Coca-Cola 1.5 L','Gaseosas',5.8],
    ['Inca Kola 600 ml','Gaseosas',3.5],
    ['Inca Kola 1 L','Gaseosas',4.5],
    ['Inca Kola 1.5 L','Gaseosas',5.8],
    ['Fanta 600 ml','Gaseosas',2.5],
    ['Guaraná 600 ml','Gaseosas',2.5]
  ];
  for (const [nombre,cat,precio] of products) {
    const [rows] = await pool.query('SELECT id FROM productos WHERE nombre=? LIMIT 1',[nombre]);
    if (!rows.length) await pool.query('INSERT INTO productos(nombre,categoria_id,precio) VALUES (?,?,?)',[nombre,id[cat],precio]);
  }

  const adminUser = process.env.ADMIN_USER || 'admin';
  const [u] = await pool.query('SELECT id FROM usuarios WHERE usuario=?',[adminUser]);
  if (!u.length) {
    const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD || 'Briam2026!', 12);
    await pool.query('INSERT INTO usuarios(nombre,usuario,password,rol) VALUES (?,?,?,?)',['Administrador BRIAM',adminUser,hash,'ADMIN']);
  }

  const cajeroUser = process.env.CAJERO_USER || 'cajero1';
  const [cajero] = await pool.query('SELECT id FROM usuarios WHERE usuario=?',[cajeroUser]);
  if (!cajero.length) {
    const hash = await bcrypt.hash(process.env.CAJERO_PASSWORD || 'Cajero2026!', 12);
    await pool.query('INSERT INTO usuarios(nombre,usuario,password,rol) VALUES (?,?,?,?)',['Cajero BRIAM',cajeroUser,hash,'CAJERO']);
  }
}

function auth(req,res,next) {
  try {
    const token = req.headers.authorization?.replace('Bearer ','');
    if (!token) return res.status(401).json({message:'Sesión requerida'});
    req.user = jwt.verify(token, process.env.JWT_SECRET || 'briam-dev-secret');
    next();
  } catch { return res.status(401).json({message:'Sesión vencida'}); }
}
function adminOnly(req,res,next) {
  if (req.user?.rol !== 'ADMIN') return res.status(403).json({message:'Solo el administrador puede realizar esta acción'});
  next();
}
async function registrarAuditoria(usuarioId, accion, detalle='') {
  try {
    await pool.query('INSERT INTO auditoria(usuario_id,accion,detalle) VALUES (?,?,?)',[usuarioId || null,accion,String(detalle || '').slice(0,255)]);
  } catch (e) {
    console.error('Auditoría:', e.message);
  }
}
async function getTodaySummary() {
  const [r] = await pool.query(`SELECT COUNT(*) pedidos, COALESCE(SUM(total),0) total,
    COALESCE(SUM(CASE WHEN metodo_pago='EFECTIVO' THEN total ELSE 0 END),0) efectivo,
    COALESCE(SUM(CASE WHEN metodo_pago='YAPE' THEN total ELSE 0 END),0) yape,
    COALESCE(SUM(CASE WHEN metodo_pago='PLIN' THEN total ELSE 0 END),0) plin
    FROM ventas WHERE DATE(fecha_hora)=CURDATE() AND estado='COMPLETADA'`);
  const [items] = await pool.query(`SELECT p.nombre, SUM(d.cantidad) cantidad, SUM(d.subtotal) importe
    FROM detalle_venta d JOIN ventas v ON v.id=d.venta_id JOIN productos p ON p.id=d.producto_id
    WHERE DATE(v.fecha_hora)=CURDATE() AND v.estado='COMPLETADA'
    GROUP BY p.id,p.nombre ORDER BY cantidad DESC, importe DESC, p.nombre ASC`);
  const [firstLast] = await pool.query(`SELECT MIN(fecha_hora) primera_venta, MAX(fecha_hora) ultima_venta
    FROM ventas WHERE DATE(fecha_hora)=CURDATE() AND estado='COMPLETADA'`);
  return { ...r[0], productos: items, primera_venta:firstLast[0].primera_venta, ultima_venta:firstLast[0].ultima_venta };
}
function fmtMoney(v) { return `S/ ${Number(v || 0).toFixed(2)}`; }
function peruDate() { return new Intl.DateTimeFormat('es-PE',{timeZone:'America/Lima',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()); }
function sqlDateLima() {
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Lima',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const o = Object.fromEntries(parts.map(p=>[p.type,p.value]));
  return `${o.year}-${o.month}-${o.day}`;
}
function createClosingPdf(summary, filePath) {
  return new Promise((resolve,reject) => {
    const doc = new PDFDocument({ margin: 44, size: 'A4' });
    const out = fs.createWriteStream(filePath); doc.pipe(out);
    doc.fontSize(22).font('Helvetica-Bold').text('BRIAM BROASTERÍA', {align:'center'});
    doc.fontSize(12).font('Helvetica').fillColor('#555').text('CIERRE DE CAJA DIARIO', {align:'center'}); doc.moveDown();
    doc.fillColor('#000').fontSize(11).text(`Fecha: ${peruDate()}`); doc.text(`Pedidos registrados: ${summary.pedidos}`); doc.moveDown(.6);
    doc.fontSize(16).font('Helvetica-Bold').text(`TOTAL DEL DÍA: ${fmtMoney(summary.total)}`); doc.moveDown();
    doc.fontSize(12).font('Helvetica-Bold').text('Ventas por método de pago');
    doc.font('Helvetica').fontSize(11).text(`Efectivo: ${fmtMoney(summary.efectivo)}`); doc.text(`Yape: ${fmtMoney(summary.yape)}`); doc.text(`Plin: ${fmtMoney(summary.plin)}`); doc.moveDown();
    doc.fontSize(12).font('Helvetica-Bold').text('Productos vendidos'); doc.moveDown(.4);
    if (!summary.productos.length) doc.font('Helvetica').fontSize(10).text('No se registraron productos vendidos en el día.');
    else summary.productos.forEach((p,i) => { if (doc.y > 735) doc.addPage(); doc.font('Helvetica').fontSize(10).text(`${i+1}. ${p.nombre}  x${p.cantidad}  —  ${fmtMoney(p.importe)}`); });
    doc.moveDown(); doc.fontSize(9).fillColor('#777').text('Reporte generado automáticamente por BRIAM POS.', {align:'center'}); doc.end();
    out.on('finish', resolve); out.on('error', reject);
  });
}
function getMailConfig() {
  const user = String(process.env.GMAIL_USER || '').trim();
  const pass = String(process.env.GMAIL_APP_PASSWORD || '').replace(/\s/g,'');
  const to = String(process.env.REPORT_EMAIL || user || '').trim();
  return {
    user,
    pass,
    to,
    configured:Boolean(user && pass && to && !user.includes('tu_correo'))
  };
}
function mailTransporter() {
  const cfg=getMailConfig();
  if(!cfg.configured) return null;
  return nodemailer.createTransport({ service:'gmail', auth:{user:cfg.user,pass:cfg.pass} });
}
async function sendClosingEmail(summary, filePath) {
  const cfg=getMailConfig();
  if (!cfg.configured) return { sent:false, to:cfg.to || null, reason:'Gmail aún no está configurado en .env' };
  const transporter = mailTransporter();
  const subject=`BRIAM BROASTERÍA - Cierre del día ${peruDate()}`;
  const text=`BRIAM BROASTERÍA\nCIERRE DEL DÍA\n\nFecha: ${peruDate()}\nPedidos: ${summary.pedidos}\nEfectivo: ${fmtMoney(summary.efectivo)}\nYape: ${fmtMoney(summary.yape)}\nPlin: ${fmtMoney(summary.plin)}\nTOTAL VENDIDO: ${fmtMoney(summary.total)}\n\nSe adjunta el reporte PDF generado por BRIAM POS.`;
  const html=`<div style="font-family:Arial,sans-serif;max-width:620px;margin:auto;color:#21170f"><h2 style="margin-bottom:4px">BRIAM BROASTERÍA</h2><p style="color:#777;margin-top:0">Cierre automático del día ${peruDate()}</p><table style="width:100%;border-collapse:collapse"><tr><td style="padding:9px;border-bottom:1px solid #eee">Pedidos</td><td style="padding:9px;border-bottom:1px solid #eee;text-align:right"><b>${summary.pedidos}</b></td></tr><tr><td style="padding:9px;border-bottom:1px solid #eee">Efectivo</td><td style="padding:9px;border-bottom:1px solid #eee;text-align:right">${fmtMoney(summary.efectivo)}</td></tr><tr><td style="padding:9px;border-bottom:1px solid #eee">Yape</td><td style="padding:9px;border-bottom:1px solid #eee;text-align:right">${fmtMoney(summary.yape)}</td></tr><tr><td style="padding:9px;border-bottom:1px solid #eee">Plin</td><td style="padding:9px;border-bottom:1px solid #eee;text-align:right">${fmtMoney(summary.plin)}</td></tr><tr><td style="padding:12px 9px;font-size:17px"><b>TOTAL VENDIDO</b></td><td style="padding:12px 9px;text-align:right;font-size:20px;color:#c94726"><b>${fmtMoney(summary.total)}</b></td></tr></table><p style="font-size:12px;color:#777">El PDF detallado del cierre está adjunto a este correo.</p></div>`;
  await transporter.sendMail({
    from:`BRIAM POS <${cfg.user}>`, to:cfg.to, subject, text, html,
    attachments:[{filename:path.basename(filePath),path:filePath}]
  });
  return { sent:true, to:cfg.to };
}

app.get('/api/health', (_req,res)=>res.json({ok:true,service:'BRIAM POS API'}));
app.post('/api/auth/login', async (req,res) => {
  const {usuario,password} = req.body;
  const [rows] = await pool.query('SELECT * FROM usuarios WHERE usuario=? AND activo=1 LIMIT 1',[usuario]);
  if (!rows.length || !(await bcrypt.compare(password || '', rows[0].password))) return res.status(401).json({message:'Credenciales incorrectas'});
  const u = rows[0];
  const token = jwt.sign({id:u.id,rol:u.rol,nombre:u.nombre}, process.env.JWT_SECRET || 'briam-dev-secret', {expiresIn:'12h'});
  await registrarAuditoria(u.id,'LOGIN',`Inicio de sesión como ${u.rol}`);
  res.json({token,usuario:{id:u.id,nombre:u.nombre,rol:u.rol}});
});
app.get('/api/auth/me', auth, async (req,res) => {
  const [rows] = await pool.query('SELECT id,nombre,usuario,rol,activo FROM usuarios WHERE id=? LIMIT 1',[req.user.id]);
  if(!rows.length || !rows[0].activo) return res.status(401).json({message:'Usuario no disponible'});
  res.json(rows[0]);
});
app.get('/api/productos', auth, async (_req,res) => {
  const [rows] = await pool.query(`SELECT p.id,p.nombre,p.precio,c.nombre categoria FROM productos p JOIN categorias c ON c.id=p.categoria_id WHERE p.activo=1 ORDER BY c.id,p.id`);
  res.json(rows);
});
app.post('/api/ventas', auth, async (req,res) => {
  const {items,metodo_pago,tipo_pedido} = req.body;
  if (!Array.isArray(items) || !items.length) return res.status(400).json({message:'El pedido está vacío'});
  if (!['EFECTIVO','YAPE','PLIN'].includes(metodo_pago)) return res.status(400).json({message:'Método de pago inválido'});
  if (!['MESA_1','MESA_2','PARA_LLEVAR'].includes(tipo_pedido)) return res.status(400).json({message:'Tipo de pedido inválido'});
  const ids = [...new Set(items.map(i => Number(i.producto_id)))];
  const marks = ids.map(()=>'?').join(',');
  const [prods] = await pool.query(`SELECT id,nombre,precio FROM productos WHERE id IN (${marks}) AND activo=1`, ids);
  const map = new Map(prods.map(p => [p.id, {precio:Number(p.precio),nombre:p.nombre}]));
  let total = 0;
  for (const i of items) {
    const prod = map.get(Number(i.producto_id)); const cantidad = Number(i.cantidad);
    if (!prod || !Number.isInteger(cantidad) || cantidad < 1) return res.status(400).json({message:'Pedido inválido'});
    total += prod.precio * cantidad;
  }
  total = Number(total.toFixed(2));
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const stamp = new Date();
    const numero = `B-${stamp.getFullYear()}${String(stamp.getMonth()+1).padStart(2,'0')}${String(stamp.getDate()).padStart(2,'0')}-${String(Date.now()).slice(-7)}`;
    const [v] = await conn.query('INSERT INTO ventas(numero_ticket,usuario_id,tipo_pedido,metodo_pago,total) VALUES (?,?,?,?,?)',[numero,req.user.id,tipo_pedido,metodo_pago,total]);
    const ticketItems=[];
    for (const i of items) {
      const prod = map.get(Number(i.producto_id)); const cantidad = Number(i.cantidad); const subtotal=Number((prod.precio*cantidad).toFixed(2));
      await conn.query('INSERT INTO detalle_venta(venta_id,producto_id,cantidad,precio_unitario,subtotal) VALUES (?,?,?,?,?)',[v.insertId,i.producto_id,cantidad,prod.precio,subtotal]);
      ticketItems.push({nombre:prod.nombre,cantidad,precio_unitario:prod.precio,subtotal});
    }
    await conn.commit();
    await registrarAuditoria(req.user.id,'VENTA',`${numero} · ${tipo_pedido} · ${metodo_pago} · S/ ${total.toFixed(2)}`);
    res.status(201).json({id:v.insertId,numero_ticket:numero,total,metodo_pago,tipo_pedido,fecha_hora:new Date().toISOString(),items:ticketItems});
  } catch (e) { await conn.rollback(); console.error(e); res.status(500).json({message:'No se pudo guardar la venta'}); }
  finally { conn.release(); }
});

app.get('/api/ventas', auth, adminOnly, async (req,res) => {
  const limit=Math.min(Math.max(Number(req.query.limit)||50,1),200);
  const [rows]=await pool.query(`SELECT v.id,v.numero_ticket,v.fecha_hora,v.tipo_pedido,v.metodo_pago,v.total,v.estado,u.nombre usuario
    FROM ventas v JOIN usuarios u ON u.id=v.usuario_id ORDER BY v.id DESC LIMIT ?`,[limit]);
  res.json(rows);
});
app.get('/api/ventas/:id', auth, adminOnly, async (req,res) => {
  const [rows]=await pool.query(`SELECT v.id,v.numero_ticket,v.fecha_hora,v.tipo_pedido,v.metodo_pago,v.total,v.estado,u.nombre usuario
    FROM ventas v JOIN usuarios u ON u.id=v.usuario_id WHERE v.id=? LIMIT 1`,[Number(req.params.id)]);
  if(!rows.length) return res.status(404).json({message:'Venta no encontrada'});
  const [items]=await pool.query(`SELECT p.nombre,d.cantidad,d.precio_unitario,d.subtotal FROM detalle_venta d JOIN productos p ON p.id=d.producto_id WHERE d.venta_id=? ORDER BY d.id`,[Number(req.params.id)]);
  res.json({...rows[0],items});
});
app.get('/api/dashboard/hoy', auth, adminOnly, async (_req,res) => {
  const resumen=await getTodaySummary();
  const [recientes]=await pool.query(`SELECT id,numero_ticket,fecha_hora,tipo_pedido,metodo_pago,total FROM ventas WHERE DATE(fecha_hora)=CURDATE() AND estado='COMPLETADA' ORDER BY id DESC LIMIT 6`);
  const [periodosRows]=await pool.query(`SELECT
    COALESCE(SUM(CASE WHEN DATE(fecha_hora)=CURDATE() THEN total ELSE 0 END),0) hoy_total,
    SUM(CASE WHEN DATE(fecha_hora)=CURDATE() THEN 1 ELSE 0 END) hoy_pedidos,
    COALESCE(SUM(CASE WHEN YEARWEEK(fecha_hora,1)=YEARWEEK(CURDATE(),1) THEN total ELSE 0 END),0) semana_total,
    SUM(CASE WHEN YEARWEEK(fecha_hora,1)=YEARWEEK(CURDATE(),1) THEN 1 ELSE 0 END) semana_pedidos,
    COALESCE(SUM(CASE WHEN YEAR(fecha_hora)=YEAR(CURDATE()) AND MONTH(fecha_hora)=MONTH(CURDATE()) THEN total ELSE 0 END),0) mes_total,
    SUM(CASE WHEN YEAR(fecha_hora)=YEAR(CURDATE()) AND MONTH(fecha_hora)=MONTH(CURDATE()) THEN 1 ELSE 0 END) mes_pedidos
    FROM ventas WHERE estado='COMPLETADA'`);
  const [porDia]=await pool.query(`SELECT DATE(fecha_hora) fecha, COUNT(*) pedidos, COALESCE(SUM(total),0) total
    FROM ventas WHERE estado='COMPLETADA' AND DATE(fecha_hora) >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
    GROUP BY DATE(fecha_hora) ORDER BY fecha ASC`);
  const p=periodosRows[0]||{};
  const periodos={
    hoy:{total:Number(p.hoy_total||0),pedidos:Number(p.hoy_pedidos||0)},
    semana:{total:Number(p.semana_total||0),pedidos:Number(p.semana_pedidos||0)},
    mes:{total:Number(p.mes_total||0),pedidos:Number(p.mes_pedidos||0)}
  };
  res.json({resumen,topProducto:resumen.productos[0]||null,recientes,periodos,porDia});
});
app.get('/api/resumen/hoy', auth, adminOnly, async (_req,res) => res.json(await getTodaySummary()));

app.get('/api/usuarios', auth, adminOnly, async (_req,res) => {
  const [rows] = await pool.query(`SELECT id,nombre,usuario,rol,activo,fecha_creacion FROM usuarios ORDER BY rol,id`);
  res.json(rows);
});
app.post('/api/usuarios', auth, adminOnly, async (req,res) => {
  const nombre=String(req.body?.nombre||'').trim();
  const usuario=String(req.body?.usuario||'').trim();
  const password=String(req.body?.password||'');
  if(!nombre || usuario.length<3 || password.length<6) return res.status(400).json({message:'Completa nombre, usuario (mín. 3) y contraseña (mín. 6).'});
  const [existe]=await pool.query('SELECT id FROM usuarios WHERE usuario=? LIMIT 1',[usuario]);
  if(existe.length) return res.status(409).json({message:'Ese usuario ya existe'});
  const hash=await bcrypt.hash(password,12);
  const [r]=await pool.query('INSERT INTO usuarios(nombre,usuario,password,rol,activo) VALUES (?,?,?,?,1)',[nombre,usuario,hash,'CAJERO']);
  await registrarAuditoria(req.user.id,'CREAR_CAJERO',`${usuario} · ${nombre}`);
  res.status(201).json({id:r.insertId,nombre,usuario,rol:'CAJERO',activo:1});
});
app.patch('/api/usuarios/:id/estado', auth, adminOnly, async (req,res) => {
  const id=Number(req.params.id);
  const activo=req.body?.activo ? 1 : 0;
  if(id===Number(req.user.id)) return res.status(400).json({message:'No puedes desactivar tu propio usuario'});
  const [rows]=await pool.query('SELECT id,usuario,rol FROM usuarios WHERE id=? LIMIT 1',[id]);
  if(!rows.length) return res.status(404).json({message:'Usuario no encontrado'});
  if(rows[0].rol!=='CAJERO') return res.status(400).json({message:'Solo se puede cambiar el estado de cajeros'});
  await pool.query('UPDATE usuarios SET activo=? WHERE id=?',[activo,id]);
  await registrarAuditoria(req.user.id,activo?'ACTIVAR_CAJERO':'DESACTIVAR_CAJERO',rows[0].usuario);
  res.json({ok:true,activo});
});
app.get('/api/auditoria', auth, adminOnly, async (req,res) => {
  const limit=Math.min(Math.max(Number(req.query.limit)||50,1),200);
  const [rows]=await pool.query(`SELECT a.id,a.accion,a.detalle,a.fecha_hora,u.nombre usuario,u.rol FROM auditoria a LEFT JOIN usuarios u ON u.id=a.usuario_id ORDER BY a.id DESC LIMIT ?`,[limit]);
  res.json(rows);
});

app.get('/api/email/estado', auth, adminOnly, async (_req,res) => {
  const cfg=getMailConfig();
  res.json({configured:cfg.configured,from:cfg.user || null,to:cfg.to || null});
});
app.post('/api/email/prueba', auth, adminOnly, async (req,res) => {
  try {
    const cfg=getMailConfig();
    if(!cfg.configured) return res.status(400).json({message:'Configura GMAIL_USER, GMAIL_APP_PASSWORD y REPORT_EMAIL en .env'});
    const transporter=mailTransporter();
    await transporter.sendMail({
      from:`BRIAM POS <${cfg.user}>`,
      to:cfg.to,
      subject:'BRIAM POS - Correo de prueba',
      text:`La configuración de correo de BRIAM POS funciona correctamente.\nFecha: ${peruDate()}`,
      html:`<div style="font-family:Arial,sans-serif"><h2>BRIAM POS</h2><p>✅ La configuración de correo funciona correctamente.</p><p>Destino: <b>${cfg.to}</b></p><p>Fecha: ${peruDate()}</p></div>`
    });
    await registrarAuditoria(req.user.id,'PRUEBA_GMAIL',`Correo enviado a ${cfg.to}`);
    res.json({sent:true,to:cfg.to,message:`Correo de prueba enviado a ${cfg.to}`});
  } catch(e) {
    console.error('Error prueba Gmail:',e.message);
    res.status(500).json({message:'No se pudo enviar el correo de prueba. Revisa la contraseña de aplicación de Google.'});
  }
});

app.get('/api/cierre/hoy/pdf', auth, adminOnly, async (_req,res) => {
  try { const summary=await getTodaySummary(); const name=`BRIAM_CIERRE_${sqlDateLima()}.pdf`; const filePath=path.join(REPORT_DIR,name); await createClosingPdf(summary,filePath); res.download(filePath,name); }
  catch (e) { console.error(e); res.status(500).json({message:'No se pudo generar el PDF'}); }
});
app.post('/api/cierre/hoy', auth, adminOnly, async (req,res) => {
  try {
    const summary = await getTodaySummary(); const fecha = sqlDateLima(); const name = `BRIAM_CIERRE_${fecha}.pdf`; const filePath = path.join(REPORT_DIR,name); await createClosingPdf(summary,filePath);
    let mail = {sent:false,to:process.env.REPORT_EMAIL || null,reason:'Correo no intentado'};
    try { mail = await sendClosingEmail(summary,filePath); }
    catch (mailErr) { console.error('Error Gmail:',mailErr.message); mail = {sent:false,to:process.env.REPORT_EMAIL || null,reason:'No se pudo enviar Gmail. Revisa la contraseña de aplicación.'}; }
    await pool.query(`INSERT INTO cierres_caja(fecha,usuario_id,cantidad_ventas,total_efectivo,total_yape,total_plin,total_general,correo_destino,correo_enviado,pdf_nombre)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE fecha_cierre=CURRENT_TIMESTAMP, usuario_id=VALUES(usuario_id), cantidad_ventas=VALUES(cantidad_ventas),
      total_efectivo=VALUES(total_efectivo),total_yape=VALUES(total_yape),total_plin=VALUES(total_plin),total_general=VALUES(total_general),
      correo_destino=VALUES(correo_destino),correo_enviado=VALUES(correo_enviado),pdf_nombre=VALUES(pdf_nombre)`,
      [fecha,req.user.id,summary.pedidos,summary.efectivo,summary.yape,summary.plin,summary.total,mail.to,mail.sent,name]);
    await registrarAuditoria(req.user.id,'CIERRE_CAJA',`Total S/ ${Number(summary.total||0).toFixed(2)} · ${summary.pedidos} pedidos`);
    res.json({message:mail.sent?'Caja cerrada y reporte enviado a Gmail.':'Caja cerrada. El PDF se generó, pero Gmail aún no está configurado o falló.',summary,pdf:name,email:mail});
  } catch (e) { console.error(e); res.status(500).json({message:'No se pudo cerrar la caja'}); }
});
app.get('/api/cierres', auth, adminOnly, async (_req,res) => {
  const [rows] = await pool.query(`SELECT id,fecha,fecha_cierre,cantidad_ventas,total_efectivo,total_yape,total_plin,total_general,correo_destino,correo_enviado,pdf_nombre FROM cierres_caja ORDER BY fecha DESC LIMIT 60`);
  res.json(rows);
});

// Módulo 6: en producción el mismo servidor entrega Angular y la API.
// Esto deja una sola URL pública y evita problemas de CORS o URLs localhost.
const projectRoot = path.join(__dirname, '..', '..');
const frontendDist = path.join(projectRoot, 'briam-frontend', 'dist', 'briam-frontend', 'browser');
const frontendIndex = path.join(frontendDist, 'index.html');

if (fs.existsSync(frontendIndex)) {
  app.use(express.static(frontendDist));
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api')) return res.sendFile(frontendIndex);
    next();
  });
}

const port = Number(process.env.PORT || 3005);
const host = process.env.HOST || '0.0.0.0';
initDB().then(() => app.listen(port, host, () => {
  console.log(`BRIAM POS listo en puerto ${port}`);
  if (!fs.existsSync(frontendIndex)) console.log('Modo local: inicia briam-frontend con npm start.');
})).catch(err => {
  console.error('\nNo se pudo iniciar BRIAM POS. Revisa MySQL y tus variables de entorno.\n',err.message); process.exit(1);
});
