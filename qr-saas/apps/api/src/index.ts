import { Elysia, t } from 'elysia';
import postgres from 'postgres';
import Redis from 'ioredis';
import { bearer, constantEqual, sha256, token } from '../../../packages/shared/src/index';
import { connectorNotifications, connectorWebSocketOptions } from './connector-notifications';
import { readPendingConnectorOrders } from './connector-notification-source';
import { readConnectorEventPage, readConnectorOrder } from './connector-order-source';
import { menuPreview, tableSessionScope } from './menu-preview';
import { posTableQr } from './pos-table-qr';
import { acknowledgeDelivery } from './connector-ack';
import { kitchenStatuses, recordKitchenStatus } from './connector-kitchen-status';
import { connectorAuthorizer, issueConnectorToken, revokeInstallation } from './connector-auth';
import { publishCatalog } from './catalog-sync';
import { BESTSELLER_STYLES, publishBestsellers } from './menu-bestsellers';
import { EVENT_KINDS, SMART_BADGES, publishSearchWords, publishSmartMenu, pullEvents, recordGuestEvents } from './smart-menu';
import { MENU_IMAGE_NAME, menuImages, postgresMenuImageStore } from './menu-images';
import { postgresBrandingStore, storeBranding } from './store-branding';
import { AddonGroups, AddonSelection, resolveCatalogAddons, type AddonGroup } from './catalog-addons';
import { enterTenant, inTenant } from './tenant-scope';
import { attemptLimiter, createPairingCode, redeemPairingCode } from './pairing';
import { portal } from './portal';
import { connectorHeartbeat, monitorSettingsLoader, postgresDevice, postgresHistory, redisStateStore, type HistoryRow } from './heartbeat';
import { connectorEvents, postgresEventSink, recordCloudEvent } from './events';
import { connectorMenuChanges } from './menu-changes';
import { connectorReports } from './reports';
import { connectorLiveSnapshots } from './business-live';
import { moduleEnabled } from './modules';
import { AcmeClient, cloudflareDnsSolver, loadAcmeAccountKey } from './acme';
import { localOrders } from './local-orders';
import { gatewayCertificates, type GatewayCertificateIssuer } from './gateway-cert';
import { branchQrHostAdmin, branchQrHostDomain, branchQrHostGuard, postgresBranchQrHostLabelWriter, postgresBranchQrHostLookup } from './branch-qr-host';
import { decideCloudOrder, expireStaleOrders, readCloudStoreAccess } from './cloud-order-access';
import { createDenialThrottle, orderAccessHttpStatus, type OrderAccessCode, type TableAccess } from './order-access-rules';
import { recordOrderRejection } from './connector-ack';
const sql=postgres(process.env.DATABASE_URL!,{max:12});
const redis=new Redis(process.env.REDIS_URL!);
const adminSecret=process.env.ADMIN_BOOTSTRAP_TOKEN!;
const connectorSecret=process.env.ALLOW_LEGACY_CONNECTOR_TOKEN==='true' ? process.env.CONNECTOR_TOKEN : undefined;
if(!adminSecret||adminSecret.length<24|| (connectorSecret && connectorSecret.length<24)) throw Error('Configure strong secrets');
const err=(status:number,message:string)=>new Response(JSON.stringify({error:message}),{status,headers:{'content-type':'application/json'}});
const isAdmin=(r:Request)=>constantEqual(bearer(r),adminSecret);
const pairAttempts=attemptLimiter(10,10*60_000);
const billRequestAttempts=attemptLimiter(20,10*60_000);
const connectorScope = {
 tenantId: process.env.CONNECTOR_TENANT_ID ?? '',
 branchId: process.env.CONNECTOR_BRANCH_ID ?? '',
};
const monitorEnabled=process.env.PORTAL_V1_MONITOR==='on';
const stateStore=redisStateStore(redis);
const monitorSettings=monitorSettingsLoader(sql);
const writeHistory=postgresHistory(sql);
const recordStatusChange=async(row:HistoryRow)=>{
 await writeHistory(row);
 await recordCloudEvent(sql,{tenantId:row.tenantId,branchId:row.branchId,installationId:row.installationId,type:'pos.status_changed',
  severity:row.health==='error'?'error':row.health==='warning'?'warning':'info',message:`${row.status}/${row.health}`,metadata:{status:row.status,health:row.health,reason:row.reason}});
};
const denials=createDenialThrottle();
const storeAccess=(tx:Parameters<typeof readCloudStoreAccess>[0],tenantId:string,branchId:string,installationId:string|null)=>
 readCloudStoreAccess(tx,{store:stateStore,settings:monitorSettings,tenantId,branchId,installationId,now:new Date()});
/** A refused public QR order: one throttled security event, and a code the guest page can explain. */
const refuseOrder=(code:OrderAccessCode,scope?:{tenantId:string;branchId:string;tableId?:string|null},status=orderAccessHttpStatus(code))=>{
 if(scope&&denials(`${scope.tenantId}:${scope.branchId}:${code}:${scope.tableId??''}`,code,Date.now()).report){
  void recordCloudEvent(sql,{tenantId:scope.tenantId,branchId:scope.branchId,type:'security.order_access_denied',severity:'warning',
   metadata:{reason_code:code,channel:'cloud_qr'}});
 }
 return Response.json({error:'the store is not taking this order',code},{status,headers:{'Cache-Control':'no-store'}});
};
const orderAccessView=(decision:ReturnType<typeof decideCloudOrder>,state:string)=>({state,code:decision.ok?null:decision.code});
const authorizeConnector=connectorAuthorizer(sql, connectorSecret ? {...connectorScope,token:connectorSecret} : undefined);

async function createTableSession(scope: typeof tableSessionScope.static) {
  const secret = token();
  const [row] = await sql<{ id: string; expires_at: Date }[]>`
    INSERT INTO table_sessions(tenant_id, branch_id, table_id, token_hash, expires_at)
    SELECT tenant_id, branch_id, id, ${sha256(secret)}, (date_trunc('day', now() AT TIME ZONE 'Asia/Bangkok') + CASE WHEN (now() AT TIME ZONE 'Asia/Bangkok')::time < time '07:00' THEN interval '7 hours' ELSE interval '1 day 7 hours' END) AT TIME ZONE 'Asia/Bangkok'
    FROM dining_tables
    WHERE id = ${scope.table_id} AND tenant_id = ${scope.tenant_id} AND branch_id = ${scope.branch_id}
    RETURNING id, expires_at
  `;
  return row ? { ...row, table_token: secret } : null;
}

/** ACME DNS-01 issuer for gateway certificates; off unless every setting is present. */
function gatewayCertificateIssuer(): GatewayCertificateIssuer | null {
  const { ACME_DIRECTORY_URL: directory, ACME_ACCOUNT_KEY_FILE: keyFile, CLOUDFLARE_DNS_TOKEN: token, CLOUDFLARE_ZONE_ID: zoneId } = process.env;
  if (!directory || !keyFile || !token || !zoneId) return null;
  const client = new AcmeClient(directory, loadAcmeAccountKey(keyFile), process.env.ACME_CONTACT_EMAIL || null);
  const dns = cloudflareDnsSolver({ token, zoneId });
  return { issue: (host, csr) => client.issue(host, csr, dns) };
}

const app=new Elysia({ websocket: connectorWebSocketOptions })
.use(branchQrHostGuard({ lookup: postgresBranchQrHostLookup(sql) }))
.use(branchQrHostAdmin({ isAdmin, setLabel: postgresBranchQrHostLabelWriter(sql) }))
.use(portal({ sql, publicOrigin: process.env.PORTAL_PUBLIC_ORIGIN ?? 'https://order.aiwittaya.com', monitor: monitorEnabled ? { store: stateStore, settings: monitorSettings } : undefined }))
// Always taken: public QR orders need the latest POS heartbeat (online check and ordering state).
.use(connectorHeartbeat({
  authorize: (request) => authorizeConnector(request, 'orders.read'),
  store: stateStore,
  settings: monitorSettings,
  recordHistory: monitorEnabled ? recordStatusChange : async () => {},
  recordDevice: monitorEnabled ? postgresDevice(sql) : async () => {},
  allowLegacy: !!connectorSecret,
}))
.use(monitorEnabled ? connectorEvents({
  authorize: (request) => authorizeConnector(request, 'orders.read'),
  sink: postgresEventSink(sql),
}) : new Elysia())
.use(connectorMenuChanges({ sql, authorize: (request) => authorizeConnector(request, 'catalog.write') }))
.use(connectorReports({ sql, authorize: (request) => authorizeConnector(request, 'catalog.write') }))
.use(monitorEnabled ? connectorLiveSnapshots(sql, (request) => authorizeConnector(request, 'catalog.write')) : new Elysia())
.use(localOrders({ sql, authorize: (request) => authorizeConnector(request, 'orders.ack') }))
.use(gatewayCertificates({ sql, authorize: (request) => authorizeConnector(request, 'tables.write'), issuer: gatewayCertificateIssuer(), domain: branchQrHostDomain() }))
.use(posTableQr({ sql, authorize: (request) => authorizeConnector(request, 'tables.write'), publicOrigin: process.env.QR_ORDERING_PUBLIC_ORIGIN, branchHostDomain: branchQrHostDomain() }))
.use(menuImages({ store: postgresMenuImageStore(sql), authorize: (request) => authorizeConnector(request, 'catalog.write') }))
.use(storeBranding({ store: postgresBrandingStore(sql), authorize: (request) => authorizeConnector(request, 'catalog.write') }))
.use(menuPreview({
  secret: adminSecret,
  isAdmin,
  createSession: createTableSession,
  readMenu: (sessionId) => sql.begin(async (tx) => {
    const [session] = await tx`SELECT tenant_id, branch_id FROM table_sessions WHERE id = ${sessionId}`;
    if (!session) return null;
    await enterTenant(tx, { tenantId: session.tenant_id, branchId: session.branch_id });
    const [row] = await tx<{ table_name: string; items: { name: string; price_satang: number }[] }[]>`
      SELECT d.name AS table_name, COALESCE((
        SELECT jsonb_agg(jsonb_build_object('name', m.name, 'price_satang', m.price_satang)
                         ORDER BY m.name, m.id)
        FROM menu_items m
        WHERE m.tenant_id = s.tenant_id AND m.branch_id = s.branch_id AND m.available
      ), '[]'::jsonb) AS items
      FROM table_sessions s
      JOIN dining_tables d ON (d.tenant_id, d.branch_id, d.id) = (s.tenant_id, s.branch_id, s.table_id)
      WHERE s.id = ${sessionId} AND s.expires_at > now() AND s.revoked_at IS NULL
    `;
    return row ?? null;
  }),
}))
.use(connectorNotifications({
 scope: connectorScope,
 async authenticate(request) {
  // The older WebSocket contract is fixed to one configured scope. Registered installations poll.
  const identity = await authorizeConnector(request, 'orders.read');
  return !!identity && identity.installationId === null;
 },
 readPending: (scope, limit) => inTenant(sql, scope, (tx) => readPendingConnectorOrders(tx, scope, limit)),
 subscribe(wake) {
  const channel = 'qr:outbox';
  const subscriber = redis.duplicate({ autoResubscribe: false, maxRetriesPerRequest: 1 });
  subscriber.on('error', () => {});
  subscriber.on('ready', () => {
   void subscriber.subscribe(channel).then(wake, () => {});
  });
  subscriber.on('message', (name) => {
   if (name === channel) wake();
  });
  return () => subscriber.disconnect();
 },
}))
.get('/health/live',()=>({ok:true}))
.get('/health/ready',async()=>{await sql`SELECT 1`;await redis.ping();return {ok:true}})
.post('/api/v1/admin/connector-installations/token',async({request,body})=>{
 if(!isAdmin(request))return err(401,'unauthorized');
 try {
  const issued = await issueConnectorToken(sql, body);
  return issued ? Response.json(issued,{headers:{'Cache-Control':'no-store'}}) : err(404,'installation not found');
 } catch(error) {
  if ((error as { code?: string })?.code==='23505') return err(409,'branch already has an active installation');
  throw error;
 }
},{body:t.Object({
 tenant_id:t.String({format:'uuid'}),branch_id:t.String({format:'uuid'}),
 installation_id:t.Optional(t.String({format:'uuid'})),label:t.String({minLength:1,maxLength:80}),
 scopes:t.Array(t.Union([t.Literal('orders.read'),t.Literal('orders.ack'),t.Literal('tables.write'),t.Literal('catalog.write')]),{minItems:1,maxItems:4,uniqueItems:true}),
})})
.post('/api/v1/admin/connector-installations/revoke',async({request,body})=>{
 if(!isAdmin(request))return err(401,'unauthorized');
 await revokeInstallation(sql,{installationId:body.installation_id,tenantId:body.tenant_id,branchId:body.branch_id});
 return {ok:true};
},{body:t.Object({installation_id:t.String({format:'uuid'}),tenant_id:t.String({format:'uuid'}),branch_id:t.String({format:'uuid'})})})
.post('/api/v1/admin/tenants',async({request,body})=>{
 if(!isAdmin(request))return err(401,'unauthorized');
 const [row]=await sql`INSERT INTO tenants(name) VALUES (${body.name}) RETURNING *`;return row;
},{body:t.Object({name:t.String({minLength:1,maxLength:100})})})
.post('/api/v1/admin/branches',async({request,body})=>{
 if(!isAdmin(request))return err(401,'unauthorized');
 const [row]=await sql`INSERT INTO branches(tenant_id,name) VALUES (${body.tenant_id},${body.name}) RETURNING *`;return row;
},{body:t.Object({tenant_id:t.String({format:'uuid'}),name:t.String({minLength:1,maxLength:100})})})
.post('/api/v1/admin/pairing-codes',async({request,body})=>{
 if(!isAdmin(request))return err(401,'unauthorized');
 const [branch]=await sql`SELECT name FROM branches WHERE tenant_id=${body.tenant_id} AND id=${body.branch_id}`;
 if(!branch)return err(404,'branch not found');
 const issued=await createPairingCode(sql,{tenantId:body.tenant_id,branchId:body.branch_id,label:body.label??`${branch.name} POS`});
 return Response.json(issued,{headers:{'Cache-Control':'no-store'}});
},{body:t.Object({tenant_id:t.String({format:'uuid'}),branch_id:t.String({format:'uuid'}),label:t.Optional(t.String({minLength:1,maxLength:80}))})})
.post('/api/v1/connectors/pair',async({request,body,server})=>{
 const client=request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()||server?.requestIP(request)?.address||'unknown';
 if(!pairAttempts.allow(client))return err(429,'too many pairing attempts');
 const paired=await redeemPairingCode(sql,body.code);
 if(!paired)return err(404,'pairing code not found or expired');
 if(monitorEnabled){
  const [installation]=await sql`SELECT tenant_id,branch_id FROM connector_installations WHERE id=${paired.installation_id}`;
  if(installation)await recordCloudEvent(sql,{tenantId:installation.tenant_id,branchId:installation.branch_id,installationId:paired.installation_id,type:'security.pairing_used',severity:'info'});
 }
 return Response.json(paired,{headers:{'Cache-Control':'no-store'}});
},{body:t.Object({code:t.String({minLength:1,maxLength:32})})})
.post('/api/v1/admin/tables',async({request,body})=>{
 if(!isAdmin(request))return err(401,'unauthorized');
 const [row]=await sql`INSERT INTO dining_tables(tenant_id,branch_id,name) VALUES (${body.tenant_id},${body.branch_id},${body.name}) RETURNING *`;return row;
},{body:t.Object({tenant_id:t.String({format:'uuid'}),branch_id:t.String({format:'uuid'}),name:t.String({minLength:1,maxLength:80})})})
.post('/api/v1/admin/menu-items',async({request,body})=>{
 if(!isAdmin(request))return err(401,'unauthorized');
 return sql.begin(async tx=>{
  const [branch]=await tx`SELECT menu_revision FROM branches WHERE tenant_id=${body.tenant_id} AND id=${body.branch_id} FOR UPDATE`;
  if(!branch)return err(404,'branch not found');
  if(branch.menu_revision)return err(409,'branch menu is managed by POS');
  const [row]=await tx`INSERT INTO menu_items(tenant_id,branch_id,external_id,name,price_satang) VALUES (${body.tenant_id},${body.branch_id},${body.external_id},${body.name},${body.price_satang}) ON CONFLICT(tenant_id,branch_id,external_id) DO UPDATE SET name=excluded.name,price_satang=excluded.price_satang,updated_at=now() RETURNING *`;
  return row;
 });
},{body:t.Object({tenant_id:t.String({format:'uuid'}),branch_id:t.String({format:'uuid'}),external_id:t.String(),name:t.String(),price_satang:t.Integer({minimum:0})})})
.get('/api/v1/connectors/catalog',async({request})=>{
 const scope=await authorizeConnector(request,'catalog.write');
 if(!scope)return err(401,'unauthorized');
 const [row]=await inTenant(sql,scope,tx=>tx`SELECT menu_revision AS revision FROM branches WHERE tenant_id=${scope.tenantId} AND id=${scope.branchId}`);
 return row ?? err(404,'branch not found');
})
.post('/api/v1/connectors/catalog',async({request,body})=>{
 const scope=await authorizeConnector(request,'catalog.write');
 if(!scope)return err(401,'unauthorized');
 const outcome=await publishCatalog(sql,scope,body);
 if(outcome==='invalid')return err(400,'invalid catalog');
 if(outcome==='missing')return err(404,'branch not found');
 if(outcome==='conflict')return err(409,'catalog revision conflict');
 return {revision:body.revision,count:body.items.length};
},{body:t.Object({
 revision:t.String({format:'uuid'}),base_revision:t.Union([t.Null(),t.String({format:'uuid'})]),
 items:t.Array(t.Object({
  external_id:t.String({minLength:1,maxLength:160}),pos_product_id:t.String({minLength:1,maxLength:128}),
  pos_variant_id:t.Union([t.Null(),t.String({minLength:1,maxLength:128})]),name:t.String({minLength:1,maxLength:200}),
  category:t.Union([t.Null(),t.String({maxLength:120})]),price_satang:t.Integer({minimum:0,maximum:100000000}),
  price_unit:t.Optional(t.Literal('kg')),addon_groups:t.Optional(AddonGroups),
  image:t.Optional(t.String({pattern:MENU_IMAGE_NAME})),
 }),{minItems:1,maxItems:1000}),
})})
.post('/api/v1/connectors/bestsellers',async({request,body})=>{
 const scope=await authorizeConnector(request,'catalog.write');
 if(!scope)return err(401,'unauthorized');
 const outcome=await publishBestsellers(sql,scope,body);
 if(outcome==='invalid')return err(400,'invalid bestsellers');
 if(outcome==='missing')return err(404,'branch not found');
 return {count:body.badge?body.items.length:0};
},{body:t.Object({
 badge:t.Union([t.Null(),t.Object({
  style:t.Union(BESTSELLER_STYLES.map((style)=>t.Literal(style))),
  label_th:t.String({minLength:1,maxLength:60}),label_en:t.String({minLength:1,maxLength:60}),
 })]),
 items:t.Array(t.Object({pos_product_id:t.String({minLength:1,maxLength:128}),rank:t.Integer({minimum:1,maximum:10})}),{maxItems:1000}),
})})
.get('/api/v1/connectors/search-words',async({request})=>{
 const scope=await authorizeConnector(request,'catalog.write');
 if(!scope)return err(401,'unauthorized');
 const [row]=await inTenant(sql,scope,tx=>tx`
   SELECT t.name || ' · ' || b.name AS branch FROM branches b JOIN tenants t ON t.id=b.tenant_id
   WHERE b.tenant_id=${scope.tenantId} AND b.id=${scope.branchId}`);
 return row ?? err(404,'branch not found');
})
.post('/api/v1/connectors/search-words',async({request,body})=>{
 const scope=await authorizeConnector(request,'catalog.write');
 if(!scope)return err(401,'unauthorized');
 const count=await publishSearchWords(sql,scope,body.words);
 return count===undefined ? err(404,'branch not found') : {count};
},{body:t.Object({
 words:t.Array(t.Object({
  term:t.String({minLength:2,maxLength:60}),
  synonyms:t.Array(t.String({minLength:2,maxLength:60}),{minItems:1,maxItems:20}),
  kind:t.Union(['synonym','alias','misspelling','abbreviation','english','ingredient','cooking_method'].map(k=>t.Literal(k))),
 }),{maxItems:500}),
})})
.post('/api/v1/connectors/smart-menu',async({request,body})=>{
 const scope=await authorizeConnector(request,'catalog.write');
 if(!scope)return err(401,'unauthorized');
 const outcome=await publishSmartMenu(sql,scope,body);
 if(outcome==='invalid')return err(400,'invalid smart menu');
 if(outcome==='missing')return err(404,'branch not found');
 return {count:body.badges.length};
},{body:t.Object({
 badges:t.Array(t.Object({pos_product_id:t.String({minLength:1,maxLength:128}),badge:t.Union(SMART_BADGES.map((badge)=>t.Literal(badge)))}),{maxItems:2000}),
 meta:t.Union([t.Null(),t.Record(t.String(),t.Unknown())]),
})})
.get('/api/v1/connectors/recommendation-events',async({request,query})=>{
 const scope=await authorizeConnector(request,'catalog.write');
 if(!scope)return err(401,'unauthorized');
 const after=Number(query.after??0);
 if(!Number.isSafeInteger(after)||after<0)return err(400,'invalid cursor');
 return {events:await pullEvents(sql,scope,after)};
})
.post('/api/v1/recommendation-events',async({request,body})=>{
 const secret=bearer(request);if(!secret)return err(401,'missing session');
 const [session]=await sql<{tenant_id:string;branch_id:string;id:string}[]>`SELECT tenant_id,branch_id,id FROM table_sessions WHERE token_hash=${sha256(secret)} AND expires_at>now() AND revoked_at IS NULL`;
 if(!session)return err(401,'invalid session');
 return {accepted:await recordGuestEvents(sql,session,body.events)};
},{body:t.Object({events:t.Array(t.Object({
 event_id:t.String({minLength:8,maxLength:64}),kind:t.Union(EVENT_KINDS.map((kind)=>t.Literal(kind))),
 recommendation_id:t.Optional(t.String({minLength:8,maxLength:64})),recommendation_type:t.Optional(t.String({maxLength:32})),
 rule_id:t.Optional(t.String({maxLength:128})),source_product_id:t.Optional(t.String({maxLength:128})),target_product_id:t.Optional(t.String({maxLength:128})),
}),{minItems:1,maxItems:50})})})
.get('/api/v1/connectors/guest-settings',async({request})=>{
 const scope=await authorizeConnector(request,'catalog.write');
 if(!scope)return err(401,'unauthorized');
 const [row]=await inTenant(sql,scope,tx=>tx`SELECT guest_scroll_percent AS scroll_percent FROM branches WHERE tenant_id=${scope.tenantId} AND id=${scope.branchId}`);
 return row ?? err(404,'branch not found');
})
.post('/api/v1/connectors/guest-settings',async({request,body})=>{
 const scope=await authorizeConnector(request,'catalog.write');
 if(!scope)return err(401,'unauthorized');
 const [row]=await inTenant(sql,scope,tx=>tx`UPDATE branches SET guest_scroll_percent=${body.scroll_percent} WHERE tenant_id=${scope.tenantId} AND id=${scope.branchId} RETURNING guest_scroll_percent AS scroll_percent`);
 return row ?? err(404,'branch not found');
},{body:t.Object({scroll_percent:t.Integer({minimum:50,maximum:100})})})
.post('/api/v1/admin/table-sessions',async({request,body})=>{
 if(!isAdmin(request))return err(401,'unauthorized');
 return await createTableSession(body) ?? err(404,'table not found');
},{body:tableSessionScope})
.get('/api/v1/menu',async({request})=>{
 const secret=bearer(request);
 const tableKey=request.headers.get('x-flo-table-key');
 if(!secret && !tableKey)return err(401,'missing session');
 if(!secret && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(tableKey!))return err(404,'table not found');
 return sql.begin(async tx=>{
  const [scope]=secret
   ? await tx`SELECT s.tenant_id,s.branch_id,d.pos_installation_id FROM table_sessions s
       JOIN dining_tables d ON (d.id,d.tenant_id,d.branch_id)=(s.table_id,s.tenant_id,s.branch_id)
       WHERE s.token_hash=${sha256(secret)} AND s.expires_at>now() AND s.revoked_at IS NULL`
   : await tx`SELECT tenant_id,branch_id,pos_installation_id,coalesce(qr_ordering_until>now(),false) AS table_open FROM dining_tables d
       WHERE qr_public_id=${tableKey} AND pos_table_id IS NOT NULL
         AND (pos_installation_id IS NULL OR EXISTS (
           SELECT 1 FROM connector_installations c WHERE c.id=d.pos_installation_id
             AND c.tenant_id=d.tenant_id AND c.branch_id=d.branch_id AND c.revoked_at IS NULL
         ))`;
  if(!scope)return secret ? refuseOrder('INVALID_TABLE_SESSION',undefined,401) : err(404,'table not found');
  await enterTenant(tx,{tenantId:scope.tenant_id,branchId:scope.branch_id});
  const access=await storeAccess(tx,scope.tenant_id,scope.branch_id,scope.pos_installation_id??null);
  const menuAccess=orderAccessView(decideCloudOrder(access,secret||scope.table_open?'open':'not_open',new Date()),access.store.state);
  const [branch]=await tx`SELECT menu_revision,guest_scroll_percent,store_logo,store_cover,branding_updated_at,bestseller_badge,smart_menu FROM branches WHERE tenant_id=${scope.tenant_id} AND id=${scope.branch_id} FOR SHARE`;
  const items=await tx`SELECT id,external_id,pos_product_id,pos_variant_id,name,price_satang,price_unit,category,addon_groups,image,bestseller_rank,smart_badge FROM menu_items WHERE tenant_id=${scope.tenant_id} AND branch_id=${scope.branch_id} AND available=true ORDER BY category,name,id`;
  return Response.json({items,menu_revision:branch?.menu_revision??null,scroll_percent:branch?.guest_scroll_percent??null,branding:branch?.branding_updated_at?{logo:branch.store_logo,cover:branch.store_cover}:null,bestseller_badge:branch?.bestseller_badge??null,smart_menu:branch?.smart_menu??null,
    order_access:menuAccess},{headers:{'Cache-Control':'no-store'}});
 });
})
.post('/api/v1/orders',async({request,body})=>{
 const secret=bearer(request),key=request.headers.get('idempotency-key');
 if(!secret||!key||key.length>128)return err(400,'session and idempotency-key required');
 const [session]=await sql`SELECT * FROM table_sessions WHERE token_hash=${sha256(secret)} AND expires_at>now() AND revoked_at IS NULL`;
 if(!session)return refuseOrder('INVALID_TABLE_SESSION',undefined,401);
 const hash=sha256(JSON.stringify(body));
 try {
 return await sql.begin(async tx=>{
   await enterTenant(tx,{tenantId:session.tenant_id,branchId:session.branch_id});
   // Serialize the branch idempotency key even when the buyer changes table sessions.
   await tx`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([session.tenant_id,session.branch_id,key])}, 0))`;
   const [table]=await tx`SELECT bill_awaiting_payment OR bill_requested_at IS NOT NULL AS bill_awaiting_payment,
     coalesce(qr_session_generation=${session.qr_generation}::uuid AND qr_ordering_until>clock_timestamp(),false) AS qr_cycle_current,
     pos_installation_id
     FROM dining_tables
     WHERE id=${session.table_id} AND tenant_id=${session.tenant_id} AND branch_id=${session.branch_id} FOR SHARE`;
   const [locked]=await tx`SELECT id FROM table_sessions WHERE id=${session.id} AND expires_at>clock_timestamp() AND revoked_at IS NULL FOR UPDATE`;
   if(!locked)return refuseOrder('INVALID_TABLE_SESSION',undefined,401);
   const [prior]=await tx`SELECT i.request_hash,i.order_id,s.table_id,s.qr_generation,s.id AS session_id FROM idempotency_records i
     JOIN orders o ON (o.id,o.tenant_id,o.branch_id)=(i.order_id,i.tenant_id,i.branch_id)
     JOIN table_sessions s ON s.id=o.table_session_id AND (s.tenant_id,s.branch_id)=(o.tenant_id,o.branch_id)
     WHERE i.tenant_id=${session.tenant_id} AND i.branch_id=${session.branch_id} AND i.key=${key}`;
   if(prior){
    const sameCycle=session.qr_generation ? prior.qr_generation===session.qr_generation : prior.session_id===session.id;
    if(prior.request_hash!==hash||prior.table_id!==session.table_id||!sameCycle)return err(409,'idempotency key reused with different table or payload');
    return {order_id:prior.order_id,replayed:true};
   }
   if(!(await moduleEnabled(tx,session.tenant_id,session.branch_id,'qr_ordering')))return Response.json({error:'qr_ordering_disabled',code:'qr_ordering_disabled'},{status:403,headers:{'Cache-Control':'no-store'}});
   const refusalScope={tenantId:session.tenant_id,branchId:session.branch_id,tableId:session.table_id};
   const access=await storeAccess(tx,session.tenant_id,session.branch_id,table?.pos_installation_id??null);
   const tableAccess:TableAccess=!table?'not_open':session.qr_generation!==null&&!table.qr_cycle_current?'session_expired':'open';
   const decision=decideCloudOrder(access,tableAccess,new Date());
   if(!decision.ok)return refuseOrder(decision.code,refusalScope);
   if(table.bill_awaiting_payment)return Response.json({error:'bill_awaiting_payment',code:'bill_awaiting_payment'},
     {status:409,headers:{'Cache-Control':'no-store'}});
   const [branch]=await tx`SELECT menu_revision FROM branches
     WHERE tenant_id=${session.tenant_id} AND id=${session.branch_id} FOR SHARE`;
   if(branch?.menu_revision && branch.menu_revision!==body.menu_revision)return err(409,'menu revision changed');
   if(body.items.reduce((sum,line)=>sum+line.quantity,0)>100)return err(400,'order exceeds quantity limit');
   const ids=[...new Set(body.items.map(x=>x.menu_item_id))];
   const menu=await tx<{id:string;name:string;price_satang:number;price_unit:string|null;addon_groups:AddonGroup[]}[]>`SELECT id,name,price_satang,price_unit,addon_groups FROM menu_items WHERE tenant_id=${session.tenant_id} AND branch_id=${session.branch_id} AND available=true AND smart_badge IS DISTINCT FROM 'sold_out' AND id IN ${tx(ids)}`;
   if(menu.length!==ids.length)return err(400,'invalid menu item');
   const lines=[];
   const combinations=new Set<string>();
   for(const item of body.items) {
    const product=menu.find(row=>row.id===item.menu_item_id)!;
    if(product.price_unit&&item.quantity!==1)return err(400,'weighed items are ordered one at a time');
    const addons=resolveCatalogAddons(product.addon_groups,item.addons??[]);
    if(!addons)return err(400,'invalid menu options');
    const kitchenPrice=product.addon_groups.some(group=>'kitchen_price' in group&&group.kitchen_price);
    const combination=JSON.stringify([product.id,addons.map(({id,quantity})=>[id,quantity]),kitchenPrice?item.note?.trim()??'':'']);
    if(combinations.has(combination))return err(400,'duplicate item ids; consolidate quantities');
    combinations.add(combination);
    const addonsPrice=addons.reduce((sum,addon)=>sum+addon.price_satang*addon.quantity,0);
    lines.push({...item,addons,name:product.name,unit:product.price_satang,line:(product.price_satang+addonsPrice)*item.quantity});
   }
   const total=lines.reduce((n,x)=>n+x.line,0);
   if(total>2147483647)return err(400,'order total exceeds limit');
   const [order]=await tx`INSERT INTO orders(tenant_id,branch_id,table_session_id,total_satang,note) VALUES (${session.tenant_id},${session.branch_id},${session.id},${total},${body.note?.trim()??''}) RETURNING id`;
   for(const x of lines)await tx`INSERT INTO order_items(order_id,menu_item_id,name_snapshot,unit_price_satang,quantity,line_total_satang,note,addons_snapshot,recommendation_id) VALUES (${order.id},${x.menu_item_id},${x.name},${x.unit},${x.quantity},${x.line},${x.note??''},${tx.json(x.addons)},${x.recommendation_id??null})`;
   await tx`INSERT INTO idempotency_records(tenant_id,branch_id,key,request_hash,order_id) VALUES (${session.tenant_id},${session.branch_id},${key},${hash},${order.id})`;
   await tx`INSERT INTO outbox_events(tenant_id,branch_id,kind,payload) VALUES (${session.tenant_id},${session.branch_id},'order.created',${tx.json({version:1,order_id:order.id,cloud_table_id:session.table_id,menu_revision:branch?.menu_revision??null,menu_locale:body.menu_locale??null})})`;
   return {order_id:order.id,total_satang:total,status:'created',replayed:false};
 });
 }catch(e){console.error(e);return err(500,'order creation failed');}
},{body:t.Object({menu_locale:t.Optional(t.String({maxLength:35,pattern:'^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$'})),menu_revision:t.Optional(t.String({format:'uuid'})),note:t.Optional(t.String({maxLength:200})),items:t.Array(t.Object({menu_item_id:t.String({format:'uuid'}),quantity:t.Integer({minimum:1,maximum:50}),note:t.Optional(t.String({maxLength:160})),addons:t.Optional(t.Array(AddonSelection,{maxItems:20})),recommendation_id:t.Optional(t.String({pattern:'^[A-Za-z0-9_-]{8,64}$'}))}),{minItems:1,maxItems:30})})})
.get('/api/v1/table-session/orders',async({request})=>{
 const secret=bearer(request);if(!secret)return err(401,'missing session');
 const [session]=await sql`SELECT tenant_id,branch_id,table_id,qr_generation,id FROM table_sessions WHERE token_hash=${sha256(secret)} AND expires_at>now() AND revoked_at IS NULL`;
 if(!session)return refuseOrder('INVALID_TABLE_SESSION',undefined,401);
 return inTenant(sql,{tenantId:session.tenant_id,branchId:session.branch_id},async tx=>{
 const [placement]=await tx`SELECT pos_installation_id,
   coalesce(qr_session_generation=${session.qr_generation}::uuid AND qr_ordering_until>clock_timestamp(),false) AS qr_cycle_current
   FROM dining_tables WHERE id=${session.table_id} AND tenant_id=${session.tenant_id} AND branch_id=${session.branch_id}`;
 const access=await storeAccess(tx,session.tenant_id,session.branch_id,placement?.pos_installation_id??null);
 await expireStaleOrders(tx,{tenantId:session.tenant_id,branchId:session.branch_id},access.maxOrderAgeS);
 const tableAccess:TableAccess=!placement?'not_open':session.qr_generation!==null&&!placement.qr_cycle_current?'session_expired':'open';
 const orders=await tx`SELECT o.id,o.status,o.reject_reason,o.total_satang,o.note,o.created_at,
   (SELECT cd.pos_order_number FROM outbox_events e JOIN connector_deliveries cd ON cd.event_id=e.id
     WHERE e.tenant_id=o.tenant_id AND e.branch_id=o.branch_id AND e.kind='order.created' AND e.payload->>'order_id'=o.id::text LIMIT 1) AS pos_order_number,
   coalesce((SELECT jsonb_agg(jsonb_build_object('name',i.name_snapshot,'quantity',i.quantity,'note',i.note,'status',i.kitchen_status,'total_satang',i.line_total_satang,
     'has_variant',m.pos_variant_id IS NOT NULL,
     'addons',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',a->>'name','quantity',(a->>'quantity')::int)),'[]'::jsonb) FROM jsonb_array_elements(i.addons_snapshot) a)
   ) ORDER BY i.id) FROM order_items i JOIN menu_items m ON m.id=i.menu_item_id
     AND m.tenant_id=o.tenant_id AND m.branch_id=o.branch_id WHERE i.order_id=o.id),'[]'::jsonb) AS items
   FROM orders o JOIN table_sessions s ON s.id=o.table_session_id AND (s.tenant_id,s.branch_id)=(o.tenant_id,o.branch_id)
   JOIN dining_tables d ON (d.id,d.tenant_id,d.branch_id)=(s.table_id,s.tenant_id,s.branch_id)
   WHERE o.tenant_id=${session.tenant_id} AND o.branch_id=${session.branch_id} AND s.table_id=${session.table_id}
     AND (CASE WHEN ${session.qr_generation}::uuid IS NULL THEN s.id=${session.id} ELSE s.qr_generation=${session.qr_generation}::uuid END)
     AND (d.pos_active_order_numbers IS NULL OR d.pos_active_orders_synced_at IS NULL OR o.created_at > d.pos_active_orders_synced_at OR NOT EXISTS (
       SELECT 1 FROM outbox_events e JOIN connector_deliveries cd ON cd.event_id=e.id
       WHERE e.tenant_id=o.tenant_id AND e.branch_id=o.branch_id AND e.kind='order.created'
         AND e.payload->>'order_id'=o.id::text AND cd.pos_order_number IS NOT NULL
         AND (cd.acknowledged_at IS NULL OR cd.acknowledged_at <= d.pos_active_orders_synced_at)
         AND NOT (d.pos_active_order_numbers ? cd.pos_order_number)
     ))
   ORDER BY o.created_at DESC LIMIT 20`;
 const [table]=await tx`SELECT d.bill_awaiting_payment,d.bill_requested_at,d.pos_bill,d.name FROM dining_tables d
   WHERE d.id=${session.table_id} AND d.tenant_id=${session.tenant_id} AND d.branch_id=${session.branch_id}`;
 return Response.json({orders,bill_awaiting_payment:table?.bill_awaiting_payment===true,
   bill_requested:table?.bill_awaiting_payment===true||!!table?.bill_requested_at,bill:table?.pos_bill??null,
   as_of:new Date().toISOString(),table_name:table?.name??null,
   order_access:orderAccessView(decideCloudOrder(access,tableAccess,new Date()),access.store.state)},{headers:{'Cache-Control':'no-store'}});
 });
})
.post('/api/v1/table-session/bill-request',async({request})=>{
 const secret=bearer(request);if(!secret)return err(401,'missing session');
 const [session]=await sql`SELECT tenant_id,branch_id,table_id,qr_generation,id FROM table_sessions WHERE token_hash=${sha256(secret)} AND expires_at>now() AND revoked_at IS NULL`;
 if(!session)return err(401,'invalid session');
 if(!billRequestAttempts.allow(session.id))return err(429,'too many bill requests');
 return inTenant(sql,{tenantId:session.tenant_id,branchId:session.branch_id},async tx=>{
  const [table]=await tx`SELECT bill_awaiting_payment,bill_requested_at,pos_bill,pos_table_id FROM dining_tables
    WHERE id=${session.table_id} AND tenant_id=${session.tenant_id} AND branch_id=${session.branch_id} FOR UPDATE`;
  if(!table?.pos_table_id)return err(409,'table closed');
  if(table.bill_awaiting_payment||table.bill_requested_at)
   return Response.json({bill_requested:true},{headers:{'Cache-Control':'no-store'}});
  // Something must be on the table's bill: the POS shared one, or this visit ordered on the Cloud.
  const [ordered]=await tx`SELECT 1 FROM orders o JOIN table_sessions s ON s.id=o.table_session_id AND (s.tenant_id,s.branch_id)=(o.tenant_id,o.branch_id)
    WHERE o.tenant_id=${session.tenant_id} AND o.branch_id=${session.branch_id} AND s.table_id=${session.table_id}
      AND (CASE WHEN ${session.qr_generation}::uuid IS NULL THEN s.id=${session.id} ELSE s.qr_generation=${session.qr_generation}::uuid END)
    LIMIT 1`;
  if(!table.pos_bill&&!ordered)return Response.json({error:'nothing to bill',code:'no_open_order'},{status:409,headers:{'Cache-Control':'no-store'}});
  await tx`UPDATE dining_tables SET bill_requested_at=now()
    WHERE id=${session.table_id} AND tenant_id=${session.tenant_id} AND branch_id=${session.branch_id}`;
  return Response.json({bill_requested:true},{headers:{'Cache-Control':'no-store'}});
 });
})
.get('/api/v1/orders/:id',async({request,params})=>{
 const secret=bearer(request);if(!secret)return err(401,'missing session');
 const [session]=await sql`SELECT id,tenant_id,branch_id FROM table_sessions WHERE token_hash=${sha256(secret)} AND expires_at>now() AND revoked_at IS NULL`;
 if(!session)return err(404,'not found');
 const [row]=await inTenant(sql,{tenantId:session.tenant_id,branchId:session.branch_id},tx=>tx`SELECT id,status,total_satang,created_at FROM orders WHERE id=${params.id} AND table_session_id=${session.id}`);
 return row??err(404,'not found');
})
.get('/api/v1/connectors/events',async({request,query})=>{
 const scope=await authorizeConnector(request,'orders.read');
 if(!scope)return err(401,'unauthorized');
 const page=await inTenant(sql, scope, async (tx) => {
  await expireStaleOrders(tx, scope, (await storeAccess(tx, scope.tenantId, scope.branchId, scope.installationId ?? null)).maxOrderAgeS);
  return readConnectorEventPage(tx, scope, query.after ?? null);
 });
 return {...page,scope:{tenant_id:scope.tenantId,branch_id:scope.branchId}};
},{query:t.Object({after:t.Optional(t.String({format:'uuid'}))})})
.get('/api/v1/connectors/capabilities',async({request})=>{
 const identity=await authorizeConnector(request,'orders.read');
 if(!identity)return err(401,'unauthorized');
 const receipt=await authorizeConnector(request,'orders.ack');
 return {automatic_acceptance:!!receipt,tenant_id:identity.tenantId,branch_id:identity.branchId};
})
.get('/api/v1/connectors/events/:id/order', async ({ request, params, query }) => {
 const scope = await authorizeConnector(request, 'orders.read');
 if (!scope) return err(401, 'unauthorized');
 const order = await inTenant(sql, scope, async (tx) => {
  await expireStaleOrders(tx, scope, (await storeAccess(tx, scope.tenantId, scope.branchId, scope.installationId ?? null)).maxOrderAgeS);
  return readConnectorOrder(tx, scope, params.id);
 });
 if (query.addons !== '1' && order?.items?.some((item) => item.addons?.length)) {
  return err(409, 'connector upgrade required for menu options');
 }
 return order ?? err(404, 'pending order not found');
}, { params: t.Object({ id: t.String({ format: 'uuid' }) }), query: t.Object({ addons: t.Optional(t.Literal('1')) }) })
.post('/api/v1/connectors/ack-receipt',async({request,body})=>{
 const scope=await authorizeConnector(request,'orders.ack');
 if(!scope)return err(401,'unauthorized');
 const outcome = await acknowledgeDelivery(sql, scope, body);
 if(outcome==='missing')return err(404,'event not found');
 if(outcome==='conflict')return err(409,'delivery receipt conflict');
 return {ok:true,pos_receipt_id:body.pos_receipt_id};
},{body:t.Object({
 event_id:t.String({format:'uuid'}), cloud_order_id:t.String({format:'uuid'}),
 pos_receipt_id:t.String({format:'uuid'}), pos_order_number:t.String({minLength:1,maxLength:80}),
})})
.post('/api/v1/connectors/order-reject',async({request,body})=>{
 const scope=await authorizeConnector(request,'orders.ack');
 if(!scope)return err(401,'unauthorized');
 const outcome=await recordOrderRejection(sql,scope,body);
 if(outcome==='missing')return err(404,'event not found');
 if(outcome==='conflict')return err(409,'order already accepted');
 return {ok:true};
},{body:t.Object({
 event_id:t.String({format:'uuid'}), cloud_order_id:t.String({format:'uuid'}),
 reason:t.String({pattern:'^[A-Z_]{3,40}$'}),
})})
.post('/api/v1/connectors/order-status',async({request,body})=>{
 const scope=await authorizeConnector(request,'orders.ack');
 if(!scope)return err(401,'unauthorized');
 const rawRevision=request.headers.get('x-flo-kitchen-revision');
 const revision=rawRevision===null?undefined:Number(rawRevision);
 if(rawRevision!==null && (!/^[1-9][0-9]*$/.test(rawRevision) ||
   !Number.isSafeInteger(revision)))return err(400,'invalid kitchen revision');
 const outcome=await recordKitchenStatus(sql,scope,{...body,revision});
 if(outcome==='missing')return err(404,'order not found');
 if(outcome==='conflict')return err(409,'order not acknowledged');
 if(outcome==='unaligned')return err(409,'order item status count mismatch');
 return {ok:true};
},{body:t.Object({order_id:t.String({format:'uuid'}),statuses:t.Array(t.Union(kitchenStatuses.map(status=>t.Literal(status))),{minItems:1,maxItems:30})})})
.listen({hostname:'0.0.0.0',port:Number(process.env.PORT??3000)});
console.log('QR API listening',app.server?.port);
