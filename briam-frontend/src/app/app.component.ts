import { CommonModule } from '@angular/common';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';

interface Product { id:number; nombre:string; categoria:string; precio:number; }
interface CartItem extends Product { cantidad:number; }
interface SummaryProduct { nombre:string; cantidad:number; importe:number; }
interface DaySummary { pedidos:number; total:number; efectivo:number; yape:number; plin:number; productos:SummaryProduct[]; primera_venta?:string|null; ultima_venta?:string|null; }
interface Sale { id:number; numero_ticket:string; fecha_hora:string; tipo_pedido?:TipoPedido; metodo_pago:string; total:number; estado:string; usuario?:string; }
interface TicketItem { nombre:string; cantidad:number; precio_unitario:number; subtotal:number; }
interface Ticket extends Sale { items:TicketItem[]; }
interface PeriodMetric { total:number; pedidos:number; }
interface DayPoint { fecha:string; pedidos:number; total:number; }
interface Dashboard { resumen:DaySummary; topProducto:SummaryProduct|null; recientes:Sale[]; periodos:{hoy:PeriodMetric;semana:PeriodMetric;mes:PeriodMetric}; porDia:DayPoint[]; }
interface SystemUser { id:number; nombre:string; usuario:string; rol:'ADMIN'|'CAJERO'; activo:number|boolean; fecha_creacion?:string; }
interface AuditRow { id:number; accion:string; detalle?:string; fecha_hora:string; usuario?:string; rol?:string; }

type View = 'caja'|'dashboard'|'historial'|'usuarios';
type TipoPedido = 'MESA_1'|'MESA_2'|'PARA_LLEVAR';
type MetodoPago = 'EFECTIVO'|'YAPE'|'PLIN';
interface DraftOrder { carrito:CartItem[]; metodoPago:MetodoPago; }

@Component({
  selector:'app-root',
  standalone:true,
  imports:[CommonModule,FormsModule],
  templateUrl:'./app.component.html',
  styleUrl:'./app.component.css'
})
export class AppComponent implements OnInit, OnDestroy {
  private api='/api';
  private clockTimer?:ReturnType<typeof setInterval>;
  token=localStorage.getItem('briam_token')||'';
  usuarioLogin=localStorage.getItem('briam_login')||'admin';
  usuario=localStorage.getItem('briam_usuario')||'';
  rol=localStorage.getItem('briam_rol')||'';
  password=''; mostrarPassword=false; recordar=true; loginError='';
  vista:View='caja'; ahora=new Date();
  productos:Product[]=[]; categoria='Todos';
  tipoPedido:TipoPedido='MESA_1';
  pedidos:Record<TipoPedido,DraftOrder>=this.cargarBorradores();
  mensaje=''; guardando=false;

  resumen:DaySummary|null=null; dashboard:Dashboard|null=null; cargandoDashboard=false;
  ventas:Sale[]=[]; cargandoHistorial=false; busqueda='';
  ticket:Ticket|null=null; ticketAbierto=false;
  cierreAbierto=false; cargandoCierre=false; cerrando=false; cierreMensaje='';
  correoEstado:{configured:boolean;from:string|null;to:string|null}|null=null; probandoCorreo=false;
  usuariosSistema:SystemUser[]=[]; cargandoUsuarios=false; usuarioMensaje='';
  nuevoCajero={nombre:'',usuario:'',password:''};
  auditoria:AuditRow[]=[];

  constructor(private http:HttpClient){}
  ngOnInit():void {
    this.clockTimer=setInterval(()=>this.ahora=new Date(),1000);
    if(this.token){ this.cargarProductos(); }
  }
  ngOnDestroy():void { if(this.clockTimer)clearInterval(this.clockTimer); }

  get categorias():string[]{ return ['Todos',...Array.from(new Set(this.productos.map(p=>p.categoria)))]; }
  get visibles():Product[]{ return this.categoria==='Todos'?this.productos:this.productos.filter(p=>p.categoria===this.categoria); }
  get carrito():CartItem[]{ return this.pedidos[this.tipoPedido].carrito; }
  set carrito(items:CartItem[]){ this.pedidos[this.tipoPedido].carrito=items; this.guardarBorradores(); }
  get metodoPago():MetodoPago { return this.pedidos[this.tipoPedido].metodoPago; }
  set metodoPago(v:MetodoPago){ this.pedidos[this.tipoPedido].metodoPago=v; this.guardarBorradores(); }
  get total():number { return this.carrito.reduce((s,i)=>s+Number(i.precio)*i.cantidad,0); }
  get unidades():number { return this.carrito.reduce((s,i)=>s+i.cantidad,0); }
  get ventasFiltradas():Sale[]{
    const q=this.busqueda.trim().toLowerCase();
    if(!q)return this.ventas;
    return this.ventas.filter(v=>`${v.numero_ticket} ${v.metodo_pago} ${v.usuario||''} ${v.total}`.toLowerCase().includes(q));
  }
  get maxVentaDia():number { return Math.max(1,...(this.dashboard?.porDia||[]).map(d=>Number(d.total)||0)); }
  alturaDia(total:number):number { return Math.max(7,Math.round((Number(total||0)/this.maxVentaDia)*100)); }
  etiquetaDia(fecha:string):string { const d=new Date(`${fecha}T12:00:00`); return new Intl.DateTimeFormat('es-PE',{weekday:'short',day:'2-digit'}).format(d).replace('.',''); }

  private cargarBorradores():Record<TipoPedido,DraftOrder>{
    const limpio:Record<TipoPedido,DraftOrder>={
      MESA_1:{carrito:[],metodoPago:'EFECTIVO'},
      MESA_2:{carrito:[],metodoPago:'EFECTIVO'},
      PARA_LLEVAR:{carrito:[],metodoPago:'EFECTIVO'}
    };
    try{
      const raw=localStorage.getItem('briam_pedidos_abiertos');
      if(!raw)return limpio;
      const saved=JSON.parse(raw);
      for(const tipo of ['MESA_1','MESA_2','PARA_LLEVAR'] as TipoPedido[]){
        if(saved?.[tipo]){
          limpio[tipo]={
            carrito:Array.isArray(saved[tipo].carrito)?saved[tipo].carrito.map((i:any)=>({...i,precio:Number(i.precio),cantidad:Number(i.cantidad)||1})):[],
            metodoPago:['EFECTIVO','YAPE','PLIN'].includes(saved[tipo].metodoPago)?saved[tipo].metodoPago:'EFECTIVO'
          };
        }
      }
    }catch{}
    return limpio;
  }
  private guardarBorradores():void{ localStorage.setItem('briam_pedidos_abiertos',JSON.stringify(this.pedidos)); }
  seleccionarPedido(tipo:TipoPedido):void{ this.tipoPedido=tipo; this.mensaje=''; }
  etiquetaTipo(tipo:TipoPedido=this.tipoPedido):string{ return tipo==='MESA_1'?'Mesa 1':tipo==='MESA_2'?'Mesa 2':'Para llevar'; }
  iconoTipo(tipo:TipoPedido):string{ return tipo==='MESA_1'?'🍽️':tipo==='MESA_2'?'🍽️':'🥡'; }
  unidadesTipo(tipo:TipoPedido):number{ return this.pedidos[tipo].carrito.reduce((s,i)=>s+i.cantidad,0); }
  totalTipo(tipo:TipoPedido):number{ return this.pedidos[tipo].carrito.reduce((s,i)=>s+Number(i.precio)*i.cantidad,0); }
  ocupado(tipo:TipoPedido):boolean{ return this.pedidos[tipo].carrito.length>0; }

  login():void{
    this.loginError='';
    this.http.post<any>(`${this.api}/auth/login`,{usuario:this.usuarioLogin,password:this.password}).subscribe({
      next:r=>{
        this.token=r.token; this.usuario=r.usuario.nombre; this.rol=r.usuario.rol;
        localStorage.setItem('briam_token',r.token); localStorage.setItem('briam_usuario',r.usuario.nombre); localStorage.setItem('briam_rol',r.usuario.rol);
        if(this.recordar)localStorage.setItem('briam_login',this.usuarioLogin); else localStorage.removeItem('briam_login');
        this.password=''; this.cargarProductos(); this.vista='caja';
      },
      error:()=>this.loginError='Usuario o contraseña incorrectos.'
    });
  }
  logout():void{
    ['briam_token','briam_usuario','briam_rol'].forEach(k=>localStorage.removeItem(k));
    this.token=''; this.usuario=''; this.rol=''; this.carrito=[]; this.ticketAbierto=false; this.cierreAbierto=false;
  }
  authHeaders():HttpHeaders { return new HttpHeaders({Authorization:`Bearer ${this.token}`}); }
  cambiarVista(v:View):void{
    if(this.rol!=='ADMIN' && v!=='caja'){ this.vista='caja'; return; }
    this.vista=v;
    if(v==='dashboard')this.cargarDashboard();
    if(v==='historial')this.cargarHistorial();
    if(v==='usuarios')this.cargarUsuarios();
  }
  cargarProductos():void{
    this.http.get<Product[]>(`${this.api}/productos`,{headers:this.authHeaders()}).subscribe({
      next:r=>this.productos=r.map(p=>({...p,precio:Number(p.precio)})),
      error:()=>this.mensaje='No se pudo conectar con el servidor.'
    });
  }
  agregar(p:Product):void{
    const item=this.carrito.find(i=>i.id===p.id);
    if(item)item.cantidad++; else this.carrito.push({...p,precio:Number(p.precio),cantidad:1});
    this.guardarBorradores(); this.mensaje='';
  }
  cambiar(item:CartItem,n:number):void { item.cantidad+=n; if(item.cantidad<=0)this.carrito=this.carrito.filter(i=>i.id!==item.id); this.guardarBorradores(); }
  limpiar():void { this.carrito=[]; this.mensaje=''; this.guardarBorradores(); }
  cobrar():void{
    if(!this.carrito.length||this.guardando)return;
    this.guardando=true; this.mensaje='Guardando venta...';
    const body={tipo_pedido:this.tipoPedido,metodo_pago:this.metodoPago,items:this.carrito.map(i=>({producto_id:i.id,cantidad:i.cantidad}))};
    this.http.post<any>(`${this.api}/ventas`,body,{headers:this.authHeaders()}).subscribe({
      next:r=>{
        this.ticket={id:r.id,numero_ticket:r.numero_ticket,fecha_hora:r.fecha_hora,tipo_pedido:r.tipo_pedido||this.tipoPedido,metodo_pago:r.metodo_pago,total:Number(r.total),estado:'COMPLETADA',usuario:this.usuario,items:(r.items||[]).map((i:any)=>({...i,precio_unitario:Number(i.precio_unitario),subtotal:Number(i.subtotal)}))};
        this.ticketAbierto=true; this.mensaje=`✓ ${this.etiquetaTipo()} · Venta ${r.numero_ticket} guardada correctamente.`; this.carrito=[]; this.guardarBorradores(); this.guardando=false;
      },
      error:e=>{ this.mensaje=e?.error?.message||'No se pudo registrar la venta.'; this.guardando=false; }
    });
  }
  cargarDashboard():void{
    if(this.rol!=='ADMIN'){ this.vista='caja'; return; }
    this.cargandoDashboard=true;
    this.http.get<Dashboard>(`${this.api}/dashboard/hoy`,{headers:this.authHeaders()}).subscribe({
      next:r=>{
        this.dashboard={
          ...r,
          resumen:this.normalizarResumen(r.resumen),
          recientes:(r.recientes||[]).map(v=>({...v,total:Number(v.total)})),
          topProducto:r.topProducto?{...r.topProducto,cantidad:Number(r.topProducto.cantidad),importe:Number(r.topProducto.importe)}:null,
          periodos:{
            hoy:{total:Number(r.periodos?.hoy?.total||0),pedidos:Number(r.periodos?.hoy?.pedidos||0)},
            semana:{total:Number(r.periodos?.semana?.total||0),pedidos:Number(r.periodos?.semana?.pedidos||0)},
            mes:{total:Number(r.periodos?.mes?.total||0),pedidos:Number(r.periodos?.mes?.pedidos||0)}
          },
          porDia:(r.porDia||[]).map(d=>({...d,total:Number(d.total),pedidos:Number(d.pedidos)}))
        };
        this.cargandoDashboard=false;
      },
      error:()=>this.cargandoDashboard=false
    });
  }
  cargarHistorial():void{
    if(this.rol!=='ADMIN'){ this.vista='caja'; return; }
    this.cargandoHistorial=true;
    this.http.get<Sale[]>(`${this.api}/ventas?limit=100`,{headers:this.authHeaders()}).subscribe({
      next:r=>{this.ventas=r.map(v=>({...v,total:Number(v.total)}));this.cargandoHistorial=false;},
      error:()=>this.cargandoHistorial=false
    });
  }
  verTicket(id:number):void{
    this.http.get<Ticket>(`${this.api}/ventas/${id}`,{headers:this.authHeaders()}).subscribe({
      next:r=>{this.ticket={...r,total:Number(r.total),items:(r.items||[]).map(i=>({...i,precio_unitario:Number(i.precio_unitario),subtotal:Number(i.subtotal)}))};this.ticketAbierto=true;}
    });
  }
  cerrarTicket():void { this.ticketAbierto=false; }
  imprimirTicket():void{
    if(!this.ticket)return;
    const t=this.ticket;
    const items=t.items.map(i=>`<tr><td>${this.escapeHtml(i.nombre)} x${i.cantidad}</td><td style="text-align:right">S/ ${i.subtotal.toFixed(2)}</td></tr>`).join('');
    const w=window.open('','_blank','width=420,height=650');
    if(!w)return;
    w.document.write(`<!doctype html><html><head><title>${t.numero_ticket}</title><style>body{font-family:Arial,sans-serif;width:72mm;margin:0 auto;padding:8mm 3mm;color:#111}h1{text-align:center;font-size:18px;margin:0}p{text-align:center;font-size:11px;margin:4px 0}.line{border-top:1px dashed #333;margin:9px 0}table{width:100%;border-collapse:collapse;font-size:11px}td{padding:3px 0}.total{font-size:17px;font-weight:700;text-align:right}.thanks{text-align:center;margin-top:14px;font-size:11px}@media print{button{display:none}}</style></head><body><h1>BRIAM BROASTERÍA</h1><p>Ticket ${this.escapeHtml(t.numero_ticket)}</p><p>${new Date(t.fecha_hora).toLocaleString('es-PE')}</p><div class="line"></div><table>${items}</table><div class="line"></div><p style="text-align:left">Pedido: <b>${this.escapeHtml(this.etiquetaTipo(t.tipo_pedido||'PARA_LLEVAR'))}</b><br>Pago: <b>${this.escapeHtml(t.metodo_pago)}</b></p><div class="total">TOTAL: S/ ${t.total.toFixed(2)}</div><div class="line"></div><div class="thanks">Gracias por su compra 🍗</div><script>window.onload=()=>{window.print();}</script></body></html>`);
    w.document.close();
  }
  cargarUsuarios():void{
    if(this.rol!=='ADMIN'){ this.vista='caja'; return; }
    this.cargandoUsuarios=true; this.usuarioMensaje='';
    this.http.get<SystemUser[]>(`${this.api}/usuarios`,{headers:this.authHeaders()}).subscribe({
      next:r=>{ this.usuariosSistema=r; this.cargandoUsuarios=false; this.cargarAuditoria(); },
      error:e=>{ this.usuarioMensaje=e?.error?.message||'No se pudieron cargar los usuarios.'; this.cargandoUsuarios=false; }
    });
  }
  crearCajero():void{
    if(this.rol!=='ADMIN')return;
    this.usuarioMensaje='';
    this.http.post<SystemUser>(`${this.api}/usuarios`,this.nuevoCajero,{headers:this.authHeaders()}).subscribe({
      next:()=>{ this.usuarioMensaje='✓ Cajero creado correctamente.'; this.nuevoCajero={nombre:'',usuario:'',password:''}; this.cargarUsuarios(); },
      error:e=>this.usuarioMensaje=e?.error?.message||'No se pudo crear el cajero.'
    });
  }
  cambiarEstadoUsuario(u:SystemUser):void{
    if(this.rol!=='ADMIN'||u.rol!=='CAJERO')return;
    const nuevo=!Boolean(u.activo);
    this.http.patch<any>(`${this.api}/usuarios/${u.id}/estado`,{activo:nuevo},{headers:this.authHeaders()}).subscribe({
      next:()=>{ u.activo=nuevo; this.usuarioMensaje=`✓ ${u.usuario} ${nuevo?'activado':'desactivado'}.`; this.cargarAuditoria(); },
      error:e=>this.usuarioMensaje=e?.error?.message||'No se pudo cambiar el estado.'
    });
  }
  cargarAuditoria():void{
    if(this.rol!=='ADMIN')return;
    this.http.get<AuditRow[]>(`${this.api}/auditoria?limit=30`,{headers:this.authHeaders()}).subscribe({next:r=>this.auditoria=r,error:()=>this.auditoria=[]});
  }
  abrirCierre():void{ if(this.rol!=='ADMIN')return; this.cierreAbierto=true; this.cierreMensaje=''; this.cargarResumen(); this.cargarEstadoCorreo(); }
  cerrarModal():void { if(!this.cerrando)this.cierreAbierto=false; }
  cargarEstadoCorreo():void{
    if(this.rol!=='ADMIN')return;
    this.http.get<{configured:boolean;from:string|null;to:string|null}>(`${this.api}/email/estado`,{headers:this.authHeaders()}).subscribe({
      next:r=>this.correoEstado=r,
      error:()=>this.correoEstado={configured:false,from:null,to:null}
    });
  }
  probarCorreo():void{
    if(this.probandoCorreo)return;
    this.probandoCorreo=true; this.cierreMensaje='Enviando correo de prueba...';
    this.http.post<any>(`${this.api}/email/prueba`,{}, {headers:this.authHeaders()}).subscribe({
      next:r=>{ this.cierreMensaje=`✓ ${r.message||'Correo de prueba enviado.'}`; this.probandoCorreo=false; this.cargarEstadoCorreo(); },
      error:e=>{ this.cierreMensaje=e?.error?.message||'No se pudo enviar el correo de prueba.'; this.probandoCorreo=false; }
    });
  }
  cargarResumen():void{
    this.cargandoCierre=true;
    this.http.get<DaySummary>(`${this.api}/resumen/hoy`,{headers:this.authHeaders()}).subscribe({
      next:r=>{ this.resumen=this.normalizarResumen(r); this.cargandoCierre=false; },
      error:()=>{ this.cierreMensaje='No se pudo calcular el cierre.'; this.cargandoCierre=false; }
    });
  }
  descargarPdf():void{
    this.http.get(`${this.api}/cierre/hoy/pdf`,{headers:this.authHeaders(),responseType:'blob'}).subscribe({
      next:blob=>{ const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download=`BRIAM_CIERRE_${new Date().toISOString().slice(0,10)}.pdf`; a.click(); URL.revokeObjectURL(url); },
      error:()=>this.cierreMensaje='No se pudo descargar el PDF.'
    });
  }
  cerrarCaja():void{
    if(this.cerrando)return;
    this.cerrando=true; this.cierreMensaje='Calculando, guardando y enviando el reporte...';
    this.http.post<any>(`${this.api}/cierre/hoy`,{}, {headers:this.authHeaders()}).subscribe({
      next:r=>{ this.resumen=this.normalizarResumen(r.summary); this.cierreMensaje=r.email?.sent?`✓ Cierre guardado y enviado a ${r.email.to}`:'✓ Cierre guardado y PDF generado. Falta configurar Gmail en el archivo .env.'; this.cerrando=false; },
      error:e=>{ this.cierreMensaje=e?.error?.message||'No se pudo cerrar la caja.'; this.cerrando=false; }
    });
  }
  private normalizarResumen(r:any):DaySummary{return {...r,pedidos:Number(r?.pedidos||0),total:Number(r?.total||0),efectivo:Number(r?.efectivo||0),yape:Number(r?.yape||0),plin:Number(r?.plin||0),productos:(r?.productos||[]).map((p:any)=>({...p,cantidad:Number(p.cantidad),importe:Number(p.importe)}))};}
  private escapeHtml(v:string):string{return String(v??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]||c));}
}
