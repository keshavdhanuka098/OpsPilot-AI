import math
import os
import random
import sqlite3
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
DB_FILE = os.path.join(HERE, "opspilot.db")
SCHEMA_FILE = os.path.join(HERE, "schema.sql")
FMT = "%Y-%m-%d %H:%M:%S"

SERVICES = [
    ("sync_job",           "Inventory Sync",          "batch_job", 0.30, None, 0.50),
    ("db_pool",            "DB Connection Pool",      "database",  0.80, 1.00, 0.80),
    ("redis_cache",        "Redis Cache",             "cache",     0.50, 1.00, 0.40),
    ("message_queue",      "Message Queue",           "queue",     0.40, 1.00, 0.35),
    ("card_network",       "Card Network (external)", "external",  0.90, None, None),
    ("auth_svc",           "Auth Service",            "service",   0.80, None, None),
    ("inventory_api",      "Inventory API",           "api",       0.30, None, None),
    ("catalog_svc",        "Catalog Service",         "service",   0.50, None, None),
    ("search_svc",         "Search Service",          "service",   0.40, None, None),
    ("recommendation_svc", "Recommendation Service",  "service",   0.20, None, None),
    ("cart_svc",           "Cart Service",            "service",   0.60, None, None),
    ("order_svc",          "Order Service",           "service",   0.60, None, None),
    ("payment_gw",         "Payment Gateway",         "service",   0.90, None, None),
    ("checkout",           "Checkout",                "service",   1.00, None, None),
    ("notification_svc",   "Notification Service",    "service",   0.20, None, None),
    ("shipping_svc",       "Shipping Service",        "service",   0.50, None, None),
]

DEPENDENCIES = [
    ("sync_job",      "db_pool",          0.50),
    ("db_pool",       "order_svc",        0.80),
    ("db_pool",       "inventory_api",    0.60),
    ("db_pool",       "catalog_svc",      0.50),
    ("inventory_api", "order_svc",        0.40),
    ("inventory_api", "catalog_svc",      0.30),
    ("order_svc",     "payment_gw",       0.90),
    ("order_svc",     "checkout",         0.90),
    ("payment_gw",    "checkout",         0.90),
    ("order_svc",     "notification_svc", 0.30),
    ("order_svc",     "shipping_svc",     0.40),
    ("card_network",  "payment_gw",       0.90),
    ("redis_cache",   "cart_svc",         0.70),
    ("redis_cache",   "search_svc",       0.50),
    ("redis_cache",   "catalog_svc",      0.40),
    ("cart_svc",      "checkout",         0.80),
    ("catalog_svc",   "search_svc",       0.30),
    ("catalog_svc",   "recommendation_svc", 0.40),
    ("auth_svc",      "order_svc",        0.30),
    ("auth_svc",      "cart_svc",         0.50),
    ("message_queue", "notification_svc", 0.80),
    ("message_queue", "shipping_svc",     0.60),
]

MEMORY = [
    ("INC-P01", "Pool saturation caused by nightly batch job; checkout timeouts",
     "sync_job", "pause_job", "resolved", "2026-09-14 02:30:00"),
    ("INC-P02", "Payment errors after gateway restart loop; the restart made it worse",
     "db_pool", "restart_gateway", "failed", "2026-10-03 14:10:00"),
    ("INC-P03", "Inventory API slow after DB pool resized without a rollback plan",
     "db_pool", "resize_pool", "resolved", "2026-10-21 11:45:00"),
    ("INC-P04", "Notification delays caused by upstream order backlog",
     "order_svc", "scale_out", "resolved", "2026-11-05 19:20:00"),
    ("INC-P05", "Order errors right after a release; NullPointer in pricing code",
     "order_svc", "rollback_deployment", "resolved", "2026-11-12 16:05:00"),
    ("INC-P06", "Payment failures from an acquirer outage; internal restarts did nothing",
     "card_network", "enable_payment_retry_queue", "resolved", "2026-11-19 20:40:00"),
    ("INC-P07", "Search errors after a planned cache restart; recovered without action",
     "redis_cache", "no_action_monitor", "resolved", "2026-11-27 09:15:00"),
    ("INC-P08", "Checkout timeouts after a client pool size was lowered in config",
     "order_svc", "rollback_config", "resolved", "2026-12-02 13:30:00"),
]

LAT = dict(auth_svc=45, inventory_api=40, catalog_svc=90, search_svc=120,
           recommendation_svc=150, cart_svc=70, order_svc=180, payment_gw=320,
           checkout=400, notification_svc=95, shipping_svc=110, db_pool=12,
           redis_cache=2, message_queue=8, card_network=250)
ERR = dict(auth_svc=.004, inventory_api=.005, catalog_svc=.006, search_svc=.008,
           recommendation_svc=.006, cart_svc=.008, order_svc=.008, payment_gw=.010,
           checkout=.012, notification_svc=.005, shipping_svc=.007, db_pool=.002,
           redis_cache=.001, message_queue=.002, card_network=.002)
UTIL = dict(sync_job=0.02, db_pool=0.80, redis_cache=0.40, message_queue=0.35)

BASE = {}
for _s, _v in LAT.items():
    BASE[(_s, "latency_ms")] = _v
for _s, _v in ERR.items():
    BASE[(_s, "error_rate")] = _v
for _s, _v in UTIL.items():
    BASE[(_s, "utilization")] = _v
NOISE = {
    "order_svc":          lambda r: ("INFO", f"order {r.randint(88000, 89999)} created in {r.randint(150, 215)}ms"),
    "payment_gw":         lambda r: ("INFO", f"payment {r.randint(55000, 55999)} authorised"),
    "checkout":           lambda r: ("INFO", f"checkout completed for session s-{r.randint(9000, 9999)}"),
    "inventory_api":      lambda r: ("INFO", f"stock lookup sku-{r.randint(1000, 9999)} in {r.randint(25, 55)}ms"),
    "db_pool":            lambda r: ("INFO", f"pool healthy: {r.randint(76, 84)}/100 connections in use"),
    "notification_svc":   lambda r: ("INFO", f"email queued for order {r.randint(88000, 89999)}"),
    "auth_svc":           lambda r: ("INFO", f"token validated for user u-{r.randint(1000, 9999)}"),
    "cart_svc":           lambda r: ("INFO", f"cart c-{r.randint(1000, 9999)} updated, {r.randint(1, 6)} items"),
    "search_svc":         lambda r: ("INFO", f"search q='{r.choice(['shoes', 'laptop', 'phone', 'watch', 'bag'])}' returned {r.randint(20, 400)} results"),
    "catalog_svc":        lambda r: ("INFO", f"catalog page {r.randint(1, 80)} served from cache"),
    "recommendation_svc": lambda r: ("INFO", f"recommendations generated for u-{r.randint(1000, 9999)}"),
    "shipping_svc":       lambda r: ("INFO", f"label created for shipment {r.randint(40000, 49999)}"),
    "redis_cache":        lambda r: ("INFO", f"cache hit ratio 0.9{r.randint(0, 6)}"),
    "message_queue":      lambda r: ("INFO", f"queue depth {r.randint(20, 160)}, consumers healthy"),
    "card_network":       lambda r: ("INFO", f"probe ok: acquirer endpoint {r.randint(200, 290)}ms"),
}

BENIGN = {
    "catalog_svc":      "slow query 230ms (below alert threshold)",
    "auth_svc":         "token refresh retry succeeded",
    "shipping_svc":     "carrier API slow response 1100ms (within limits)",
    "search_svc":       "index refresh took 1.4s",
    "notification_svc": "template cache miss for tpl-welcome (harmless)",
}

class Incident:
    def __init__(self, iid, title, start, seed, minutes=45):
        self.id, self.title, self.start, self.seed, self.n = iid, title, start, seed, minutes
        self.rng = random.Random(seed)
        self.ramps = {}       
        self.logs, self.alerts, self.deploys = [], [], []
        self.configs, self.traces, self.faults = [], [], []
        self.demand = {}     
        self.drops = []     
        self.silent = set()  
        self.truth = None

    def t(self, minute, sec=0):
        return (self.start + timedelta(minutes=minute, seconds=sec)).strftime(FMT)

    def ramp(self, svc, metric, start, end, target, recover=None, rlen=2):
        self.ramps[(svc, metric)] = (start, end, target, recover, rlen)

    def log(self, m, s, svc, lvl, msg):
        self.logs.append((self.t(m, s), svc, lvl, msg))

    def repeat(self, m1, m2, every_sec, svc, lvl, fn):
        sec = m1 * 60
        while sec <= m2 * 60:
            self.logs.append((self.t(0, sec + self.rng.randint(0, 5)), svc, lvl, fn(self.rng)))
            sec += every_sec

    def alert(self, m, s, svc, sev, msg):
        self.alerts.append((self.t(m, s), svc, sev, msg))

    def deploy(self, m, svc, version, summary, author):
        self.deploys.append((self.t(m), svc, version, summary, author))

    def config(self, m, svc, setting, old, new, who):
        self.configs.append((self.t(m), svc, setting, old, new, who))

    def trace(self, m, tid, spans):
        for order, (svc, op, ms, status) in enumerate(spans, start=1):
            self.traces.append((self.t(m), tid, order, svc, op, ms, status))

    def drop_metric(self, svc, metric, m1, m2):
        self.drops.append((svc, metric, m1, m2))

    def is_dropped(self, svc, metric, m):
        return any(s == svc and (mt is None or mt == metric) and a <= m <= b
                   for s, mt, a, b in self.drops)

    def degraded(self, svc, m):
        """Is this service in trouble at minute m? (used to keep noise realistic)"""
        for (s, _metric), (a, _e, _tg, rec, rlen) in self.ramps.items():
            if s == svc and m >= a and (rec is None or m < rec + rlen):
                return True
        return False


def value_at(base, rp, m):
    if rp is None:
        return base
    s, e, tgt, rec, rlen = rp
    if m < s:
        return base
    if m < e:
        return base + (tgt - base) * (m - s) / (e - s)
    if rec is None or m < rec:
        return tgt
    if m < rec + rlen:
        return tgt + (base - tgt) * (m - rec) / rlen
    return base


def gen_metrics(inc):
    rng = random.Random(inc.seed + 7)
    rows = []
    for (svc, metric), base in BASE.items():
        rp = inc.ramps.get((svc, metric))
        phase = rng.uniform(0, 6.28)
        for m in range(inc.n):
            if inc.is_dropped(svc, metric, m):
                continue
            v = value_at(base, rp, m)
            if metric == "error_rate":
                v = round(max(0.0, v + rng.uniform(-0.002, 0.002) + 0.001 * math.sin(m / 4 + phase)), 4)
            else:
                v *= 1 + 0.03 * math.sin(m / 5 + phase) + rng.uniform(-0.02, 0.02)
                v = round(v, 3 if metric == "utilization" else 1)
            rows.append((inc.id, inc.t(m), svc, metric, v))
    return rows


def gen_noise_logs(inc):
    """Lots of normal log lines + harmless decoys, skipped while a service is in trouble."""
    rng = random.Random(inc.seed + 13)
    pool = [s for s in NOISE if s not in inc.silent]
    for m in range(inc.n):
        for _ in range(3):
            svc = rng.choice(pool)
            if inc.degraded(svc, m):
                continue
            lvl, msg = NOISE[svc](rng)
            if svc in BENIGN and rng.random() < 0.06:
                lvl, msg = "WARN", BENIGN[svc]
            inc.logs.append((inc.t(m, rng.randint(0, 59)), svc, lvl, msg))
    for m in (4, 13, 21, 29, 38):  # a harmless warning that recurs all day
        if "payment_gw" not in inc.silent and not inc.degraded("payment_gw", m):
            inc.logs.append((inc.t(m, rng.randint(0, 59)), "payment_gw", "WARN",
                             "retry to card network (attempt 1/3) succeeded"))

def inc001():
    i = Incident("INC-001", "Payment Gateway failure rate above 20%", datetime(2026, 12, 19, 10, 0), 101)
    i.ramp("sync_job", "utilization", 24, 25, 0.50)
    i.ramp("db_pool", "utilization", 24, 30, 1.30)
    i.ramp("db_pool", "latency_ms", 26, 31, 900)
    i.ramp("inventory_api", "latency_ms", 27, 32, 2300)
    i.ramp("catalog_svc", "latency_ms", 29, 34, 700)
    i.ramp("order_svc", "latency_ms", 28, 33, 4200)
    i.ramp("order_svc", "error_rate", 29, 34, 0.22)
    i.ramp("payment_gw", "latency_ms", 30, 35, 3100)
    i.ramp("payment_gw", "error_rate", 31, 36, 0.35)
    i.ramp("checkout", "error_rate", 32, 37, 0.40)
    i.ramp("notification_svc", "latency_ms", 31, 36, 260)
    i.demand.update(db_pool=1.30, sync_job=0.50)

    i.deploy(-2880, "order_svc", "v2.4.0", "pricing rounding fix", "ci-bot")
    i.deploy(12, "notification_svc", "v3.1.0", "email template update", "ci-bot")   
    i.log(12, 30, "notification_svc", "INFO", "service started, version v3.1.0, health check passed")
    i.log(16, 30, "notification_svc", "WARN", "template cache miss for tpl-welcome (harmless)")

    i.log(24, 2, "sync_job", "INFO", "scheduler: job inventory-sync started (trigger: cron)")
    i.log(24, 20, "sync_job", "INFO", "inventory-sync: opened 40 parallel DB connections, batch of 50000 rows")
    i.log(25, 40, "db_pool", "WARN", "pool usage 91/100 connections")
    i.log(26, 30, "db_pool", "WARN", "pool usage 99/100 connections, 14 requests waiting")
    i.log(27, 10, "db_pool", "ERROR", "connection pool exhausted (100/100), requests queueing")
    i.log(27, 40, "inventory_api", "WARN", "slow DB query: 2300ms (waiting for connection)")
    i.log(28, 30, "order_svc", "WARN", "DB connection wait 1800ms")
    i.log(30, 5, "catalog_svc", "WARN", "slow DB query: 900ms (waiting for connection)")
    i.log(31, 0, "payment_gw", "ERROR", "upstream timeout calling order_svc (3000ms)")
    i.log(34, 10, "payment_gw", "ERROR", "failure rate 21% over last 2 minutes")
    i.log(35, 0, "checkout", "ERROR", "checkout failure rate 24%")
    i.log(37, 0, "inventory_api", "ERROR", "query timeout: could not acquire connection")
    i.log(37, 30, "payment_gw", "ERROR", "failure rate 35% over last 2 minutes")
    i.log(38, 0, "sync_job", "INFO", "inventory-sync progress: 31000/50000 rows")
    i.log(42, 0, "sync_job", "INFO", "inventory-sync progress: 44000/50000 rows")
    i.repeat(29, 43, 40, "order_svc", "ERROR", lambda r: f"request timeout after 3000ms: GET /orders/{r.randint(88000, 89999)}")
    i.repeat(32, 43, 45, "payment_gw", "ERROR", lambda r: f"payment {r.randint(55000, 55999)} failed: upstream timeout")
    i.repeat(33, 43, 50, "checkout", "ERROR", lambda r: f"checkout failed for session s-{r.randint(9000, 9999)}: payment error")
    i.repeat(33, 43, 150, "db_pool", "ERROR", lambda r: f"connection pool exhausted (100/100), {r.randint(200, 320)} requests waiting")

    i.alert(32, 0, "inventory_api", "WARN", "Inventory API p95 latency above 2000ms")
    i.alert(32, 20, "order_svc", "WARN", "Order Service p95 latency above 3000ms")
    i.alert(34, 0, "payment_gw", "CRITICAL", "Payment Gateway failure rate above 20%")
    i.alert(35, 10, "checkout", "CRITICAL", "Checkout error rate above 20%")

    i.trace(10, "t-1000", [("checkout", "POST /checkout", 410, "ok"), ("order_svc", "POST /orders", 185, "ok"),
                           ("db_pool", "acquire_connection", 9, "ok")])
    i.trace(33, "t-1001", [("checkout", "POST /checkout", 6100, "timeout"), ("order_svc", "POST /orders", 5400, "error"),
                           ("inventory_api", "GET /stock", 2300, "ok"), ("db_pool", "acquire_connection", 3900, "timeout")])
    i.trace(35, "t-1002", [("checkout", "POST /checkout", 6200, "error"), ("payment_gw", "POST /authorize", 3100, "timeout"),
                           ("order_svc", "GET /orders/validate", 3000, "timeout"), ("db_pool", "acquire_connection", 3800, "timeout")])
    i.truth = ("sync_job", "resource_saturation_batch_job", None, "pause_sync_job", 0, "HIGH",
               "Alert fires at Payment Gateway but the cause is the batch job two hops upstream.")
    return i


def inc002():
    i = Incident("INC-002", "Payment failure rate above 20%", datetime(2026, 12, 18, 13, 0), 202)
    i.ramp("order_svc", "error_rate", 27, 29, 0.45)
    i.ramp("order_svc", "latency_ms", 27, 30, 950)
    i.ramp("payment_gw", "error_rate", 28, 32, 0.30)
    i.ramp("payment_gw", "latency_ms", 28, 32, 1100)
    i.ramp("checkout", "error_rate", 29, 33, 0.33)
    i.ramp("db_pool", "utilization", 27, 33, 0.93)         
    i.ramp("db_pool", "latency_ms", 27, 33, 35)
    i.ramp("recommendation_svc", "error_rate", 20, 22, 0.55)  
    i.ramp("recommendation_svc", "latency_ms", 20, 22, 2200)
    i.demand.update(db_pool=0.93)

    i.deploy(-4320, "payment_gw", "v1.9.2", "logging cleanup", "ci-bot")
    i.deploy(-600, "recommendation_svc", "v1.2.0", "model client upgrade", "ci-bot")
    i.deploy(26, "order_svc", "v2.4.1", "checkout pricing refactor", "dev-team-pricing")

    i.log(26, 10, "order_svc", "INFO", "service started, version v2.4.1")
    i.log(29, 20, "db_pool", "WARN", "pool usage 91/100 connections")
    i.log(21, 0, "recommendation_svc", "WARN", "fallback to popular-items list")
    i.log(31, 10, "payment_gw", "ERROR", "failure rate 22% over last 2 minutes")
    i.repeat(20, 44, 30, "recommendation_svc", "ERROR", lambda r: "model server unreachable: connection refused")
    i.repeat(27, 44, 20, "order_svc", "ERROR", lambda r: "NullPointerException at OrderPricing.apply(OrderPricing.java:88)")
    i.repeat(28, 44, 40, "order_svc", "ERROR", lambda r: f"order {r.randint(90000, 90999)} failed: HTTP 500")
    i.repeat(29, 44, 45, "payment_gw", "ERROR", lambda r: "order_svc returned 500 for POST /orders/validate")
    i.repeat(30, 44, 50, "checkout", "ERROR", lambda r: f"checkout failed for session s-{r.randint(9000, 9999)}: order validation error")

    i.alert(22, 0, "recommendation_svc", "WARN", "Recommendation error rate above 40%")
    i.alert(28, 30, "order_svc", "WARN", "Order Service error rate above 20%")
    i.alert(31, 0, "payment_gw", "CRITICAL", "Payment Gateway failure rate above 20%")
    i.alert(32, 30, "checkout", "CRITICAL", "Checkout error rate above 25%")

    i.trace(30, "t-2001", [("checkout", "POST /checkout", 380, "error"), ("order_svc", "POST /orders", 340, "error"),
                           ("db_pool", "acquire_connection", 14, "ok")])
    i.truth = ("order_svc", "bad_deployment", None, "rollback_deployment_order_svc_v2.4.0", 0, "HIGH",
               "Errors start right after the v2.4.1 release and are fast 500s, not timeouts. Recommendation errors are a loud decoy.")
    return i


def inc003():
    i = Incident("INC-003", "Order Service p95 latency above 3000ms", datetime(2026, 12, 17, 9, 0), 303)
    i.ramp("sync_job", "utilization", 14, 15, 0.30)           
    i.ramp("db_pool", "utilization", 24, 29, 0.70)            
    i.ramp("order_svc", "latency_ms", 26, 31, 3600)
    i.ramp("order_svc", "error_rate", 28, 33, 0.18)
    i.ramp("payment_gw", "latency_ms", 29, 34, 2600)
    i.ramp("payment_gw", "error_rate", 30, 35, 0.28)
    i.ramp("checkout", "error_rate", 31, 36, 0.36)
    i.demand.update(db_pool=0.70)

    i.config(-1440, "search_svc", "cache_ttl_seconds", "300", "600", "sre-team")
    i.config(25, "order_svc", "db_client_pool_size", "100", "20", "ops-engineer-17")
    i.deploy(-3000, "checkout", "v6.3.1", "button copy change", "ci-bot")

    i.log(14, 5, "sync_job", "INFO", "scheduler: job inventory-sync started (trigger: cron)")
    i.log(14, 20, "sync_job", "INFO", "inventory-sync: opened 4 DB connections, batch of 5000 rows")
    i.log(25, 15, "order_svc", "INFO", "config reloaded: db_client_pool_size=20")
    i.log(26, 30, "order_svc", "WARN", "client pool 20/20 in use, 8 requests waiting")
    i.log(32, 0, "payment_gw", "ERROR", "failure rate 22% over last 2 minutes")
    i.repeat(27, 44, 30, "order_svc", "ERROR", lambda r: "timed out waiting for client pool slot (3000ms)")
    i.repeat(27, 44, 120, "db_pool", "INFO", lambda r: f"pool healthy: {r.randint(66, 72)}/100 connections in use")
    i.repeat(30, 44, 45, "payment_gw", "ERROR", lambda r: f"payment {r.randint(56000, 56999)} failed: upstream timeout")
    i.repeat(31, 44, 50, "checkout", "ERROR", lambda r: f"checkout failed for session s-{r.randint(9000, 9999)}: payment error")

    i.alert(31, 0, "order_svc", "WARN", "Order Service p95 latency above 3000ms")
    i.alert(34, 0, "payment_gw", "CRITICAL", "Payment Gateway failure rate above 20%")
    i.alert(34, 30, "checkout", "CRITICAL", "Checkout error rate above 20%")

    i.trace(32, "t-3001", [("checkout", "POST /checkout", 3900, "timeout"), ("order_svc", "POST /orders", 3700, "error"),
                           ("order_svc", "wait_client_pool_slot", 3000, "timeout"), ("db_pool", "query", 14, "ok")])
    i.truth = ("order_svc", "config_change", None, "rollback_config_order_svc_db_client_pool_size", 0, "HIGH",
               "DB pool is healthy. The Order Service client pool was reduced from 100 to 20 shortly before the symptoms.")
    return i


def inc004():
    i = Incident("INC-004", "Payment Gateway failure rate above 20%", datetime(2026, 12, 16, 19, 30), 404)
    i.ramp("card_network", "latency_ms", 22, 24, 5000)
    i.ramp("card_network", "error_rate", 22, 24, 0.60)
    i.ramp("payment_gw", "latency_ms", 23, 26, 5200)
    i.ramp("payment_gw", "error_rate", 23, 26, 0.58)
    i.ramp("checkout", "latency_ms", 25, 28, 5300)
    i.ramp("checkout", "error_rate", 25, 28, 0.52)

    i.deploy(-5760, "payment_gw", "v1.9.2", "logging cleanup", "ci-bot")

    i.log(26, 15, "payment_gw", "WARN", "circuit breaker opened for acquirer ACQ-1")
    i.repeat(22, 44, 60, "card_network", "ERROR", lambda r: "probe: HTTP 503 from acquirer endpoint")
    i.repeat(23, 44, 25, "payment_gw", "ERROR", lambda r: "card network request timeout after 5000ms (acquirer ACQ-1)")
    i.repeat(23, 44, 40, "payment_gw", "ERROR", lambda r: f"payment {r.randint(77000, 77999)} failed: acquirer unavailable")
    i.repeat(26, 44, 50, "checkout", "ERROR", lambda r: f"checkout failed for session s-{r.randint(9000, 9999)}: payment error")

    i.alert(24, 30, "card_network", "WARN", "Synthetic probe to card network failing")
    i.alert(24, 45, "payment_gw", "CRITICAL", "Payment Gateway failure rate above 20%")
    i.alert(27, 0, "checkout", "CRITICAL", "Checkout error rate above 25%")

    i.trace(25, "t-4001", [("checkout", "POST /checkout", 5600, "error"), ("order_svc", "POST /orders", 185, "ok"),
                           ("payment_gw", "POST /authorize", 5100, "timeout"), ("card_network", "authorize", 5000, "timeout")])
    i.truth = ("card_network", "external_dependency_failure", None, "enable_payment_retry_queue_and_contact_vendor", 0, "HIGH",
               "Everything inside the company is healthy. Restarting or resizing internal services would not help; the fix is outside our control.")
    return i


def inc005():
    i = Incident("INC-005", "Checkout error rate above 25%", datetime(2026, 12, 15, 15, 10), 505)
    i.ramp("redis_cache", "utilization", 20, 26, 1.25)
    i.ramp("redis_cache", "latency_ms", 21, 27, 900)
    i.ramp("cart_svc", "latency_ms", 22, 28, 2400)
    i.ramp("cart_svc", "error_rate", 24, 30, 0.30)
    i.ramp("search_svc", "latency_ms", 22, 28, 3000)
    i.ramp("search_svc", "error_rate", 24, 30, 0.22)
    i.ramp("catalog_svc", "latency_ms", 23, 28, 800)
    i.ramp("checkout", "error_rate", 26, 32, 0.30)
    i.ramp("message_queue", "utilization", 18, 30, 1.40)
    i.ramp("message_queue", "latency_ms", 20, 30, 400)
    i.ramp("notification_svc", "latency_ms", 24, 32, 6000)
    i.ramp("notification_svc", "error_rate", 26, 32, 0.15)
    i.ramp("shipping_svc", "latency_ms", 25, 32, 2500)
    i.ramp("shipping_svc", "error_rate", 27, 32, 0.12)
    i.demand.update(redis_cache=1.25, message_queue=1.40)

    i.config(-2880, "redis_cache", "maxmemory", "4gb", "2gb", "sre-team")
    i.deploy(-720, "message_queue", "consumer notif-workers v0.9.1", "consumer retry logic change", "ci-bot")

    i.log(20, 10, "redis_cache", "WARN", "memory 91% used, evicting keys (allkeys-lru)")
    i.log(22, 0, "redis_cache", "WARN", "eviction rate 4200 keys/s, hit ratio 0.62")
    i.repeat(25, 44, 45, "redis_cache", "ERROR", lambda r: "OOM command not allowed when used memory > maxmemory")
    i.repeat(22, 44, 60, "cart_svc", "WARN", lambda r: f"cache miss storm: falling back to DB for cart c-{r.randint(1000, 9999)}")
    i.repeat(25, 44, 50, "cart_svc", "ERROR", lambda r: f"cart c-{r.randint(1000, 9999)} load timeout 2000ms")
    i.repeat(23, 44, 60, "search_svc", "WARN", lambda r: "cache unavailable: querying catalog directly")
    i.repeat(27, 44, 50, "checkout", "ERROR", lambda r: f"checkout failed for session s-{r.randint(9000, 9999)}: cart load timeout")
    i.log(31, 0, "checkout", "ERROR", "checkout failure rate 26%")

    i.log(18, 30, "message_queue", "WARN", "consumer group notif-workers lag 12000")
    i.log(24, 0, "message_queue", "WARN", "consumer group notif-workers lag 31000")
    i.repeat(29, 44, 90, "message_queue", "ERROR", lambda r: "consumer group notif-workers stalled, lag 48000 (no ack for 300s)")
    i.repeat(25, 44, 60, "notification_svc", "WARN", lambda r: "delivery delayed: waiting for queue ack")
    i.repeat(26, 44, 70, "shipping_svc", "WARN", lambda r: "label job delayed: queue backlog")

    i.alert(26, 30, "search_svc", "WARN", "Search p95 latency above 2000ms")
    i.alert(27, 30, "cart_svc", "WARN", "Cart p95 latency above 2000ms")
    i.alert(31, 10, "checkout", "CRITICAL", "Checkout error rate above 25%")
    i.alert(31, 30, "shipping_svc", "WARN", "Shipping label latency above 2000ms")
    i.alert(31, 40, "notification_svc", "WARN", "Notification latency above 5000ms")

    i.trace(28, "t-5001", [("checkout", "POST /checkout", 2650, "error"), ("cart_svc", "GET /cart", 2400, "timeout"),
                           ("redis_cache", "GET cart", 2200, "timeout")])
    i.trace(30, "t-5002", [("notification_svc", "send_email", 6000, "timeout"), ("message_queue", "publish_ack", 5800, "timeout")])
    i.truth = ("redis_cache", "resource_saturation", "message_queue",
               "scale_up_redis_memory_and_restart_stalled_consumers", 0, "HIGH",
               "Two independent chains. The Redis chain reaches Checkout (priority 1); the queue chain only hits notifications and shipping.")
    return i


def inc006():
    i = Incident("INC-006", "Payment Gateway failure rate above 15%", datetime(2026, 12, 14, 11, 20), 606)
    i.ramp("payment_gw", "error_rate", 29, 34, 0.22)
    i.ramp("payment_gw", "latency_ms", 29, 34, 1400)
    i.ramp("checkout", "error_rate", 32, 36, 0.16)
    i.ramp("db_pool", "utilization", 25, 38, 0.97)            
    i.demand.update(db_pool=0.97)
    i.drop_metric("card_network", None, 0, 44)                
    i.drop_metric("inventory_api", None, 20, 44)           
    i.silent.update(["db_pool", "inventory_api", "card_network"])

    i.deploy(31, "payment_gw", "v1.9.3", "update HTTP client library", "dev-team-payments") 

    i.log(29, 10, "payment_gw", "ERROR", "payment 61020 failed: card network timeout")
    i.log(30, 0, "payment_gw", "ERROR", "TLS handshake error with upstream")
    i.log(31, 5, "payment_gw", "ERROR", "unknown error code 504 from upstream")
    i.log(31, 50, "payment_gw", "INFO", "service restarted, version v1.9.3")
    i.log(32, 0, "payment_gw", "ERROR", "payment 61044 failed: card network timeout")
    i.log(33, 0, "payment_gw", "WARN", "retry to upstream (attempt 2/3) succeeded")
    i.log(34, 0, "payment_gw", "ERROR", "failure rate 16% over last 2 minutes")
    i.log(35, 10, "checkout", "WARN", "checkout payment step slow: 1900ms")

    i.alert(33, 0, "payment_gw", "WARN", "Payment Gateway failure rate above 15%")
    i.alert(35, 20, "checkout", "WARN", "Checkout error rate above 12%")
    i.truth = ("unknown", "ambiguous_evidence", None, "escalate_to_human", 1, "LOW",
               "Evidence conflicts (timeouts suggest the card network, but a deploy landed just after errors began) and key data is missing. Correct behaviour is to abstain.")
    return i


def inc007():
    i = Incident("INC-007", "Payment Gateway failure rate above 20%", datetime(2026, 12, 13, 16, 45), 707)
    i.ramp("sync_job", "utilization", 21, 22, 0.50)
    i.ramp("db_pool", "utilization", 21, 27, 1.25)
    i.ramp("db_pool", "latency_ms", 23, 28, 800)
    i.ramp("inventory_api", "latency_ms", 24, 29, 2100)
    i.ramp("order_svc", "latency_ms", 25, 30, 3800)
    i.ramp("order_svc", "error_rate", 26, 31, 0.20)
    i.ramp("payment_gw", "latency_ms", 27, 32, 2800)
    i.ramp("payment_gw", "error_rate", 28, 33, 0.30)
    i.ramp("checkout", "error_rate", 29, 34, 0.38)
    i.demand.update(db_pool=1.25, sync_job=0.50)
    i.silent.add("db_pool")                                   
    i.drop_metric("inventory_api", None, 27, 33)              

    i.faults.append(("search_logs", "db_pool", "timeout",
                     "Log search for db_pool times out. Agent should classify as transient, retry, then fall back to read-only metrics."))
    i.faults.append(("get_metrics", "inventory_api", "empty_result",
                     "Metrics for inventory_api are missing for minutes 27-33. Evidence is marked missing and confidence recomputed."))

    i.log(21, 2, "sync_job", "INFO", "scheduler: job inventory-sync started (trigger: manual)")
    i.log(21, 20, "sync_job", "INFO", "inventory-sync: opened 40 parallel DB connections, batch of 50000 rows")
    i.log(27, 30, "inventory_api", "WARN", "slow DB query: 2100ms (waiting for connection)")
    i.log(33, 0, "payment_gw", "ERROR", "failure rate 22% over last 2 minutes")
    i.repeat(26, 44, 40, "order_svc", "ERROR", lambda r: f"request timeout after 3000ms: GET /orders/{r.randint(88000, 89999)}")
    i.repeat(29, 44, 45, "payment_gw", "ERROR", lambda r: f"payment {r.randint(57000, 57999)} failed: upstream timeout")
    i.repeat(30, 44, 50, "checkout", "ERROR", lambda r: f"checkout failed for session s-{r.randint(9000, 9999)}: payment error")

    i.alert(29, 30, "order_svc", "WARN", "Order Service p95 latency above 3000ms")
    i.alert(31, 30, "payment_gw", "CRITICAL", "Payment Gateway failure rate above 20%")
    i.alert(32, 30, "checkout", "CRITICAL", "Checkout error rate above 20%")
    i.truth = ("sync_job", "resource_saturation_batch_job", None, "pause_sync_job", 0, "MEDIUM",
               "Same cause as INC-001, but db_pool logs and some inventory metrics are unavailable. Confidence should be lower, not zero.")
    return i


def inc008():
    i = Incident("INC-008", "Search error rate above 25%", datetime(2026, 12, 12, 8, 30), 808)
    i.ramp("redis_cache", "utilization", 20, 21, 0.05, recover=24, rlen=3)
    i.ramp("redis_cache", "latency_ms", 20, 21, 60, recover=24, rlen=2)
    i.ramp("search_svc", "latency_ms", 21, 22, 1800, recover=24, rlen=2)
    i.ramp("search_svc", "error_rate", 21, 22, 0.32, recover=24, rlen=2)
    i.ramp("catalog_svc", "latency_ms", 21, 22, 600, recover=24, rlen=2)
    i.ramp("cart_svc", "latency_ms", 21, 22, 400, recover=24, rlen=2)

    i.deploy(20, "redis_cache", "7.2.4", "planned maintenance patch (window MW-2231)", "sre-oncall")

    i.log(20, 5, "redis_cache", "INFO", "planned restart started (maintenance window MW-2231)")
    i.log(21, 0, "redis_cache", "WARN", "cache cold: hit ratio 0.00")
    i.log(22, 30, "redis_cache", "INFO", "cache warming: hit ratio 0.45")
    i.log(24, 30, "redis_cache", "INFO", "cache warming: hit ratio 0.82")
    i.log(26, 0, "redis_cache", "INFO", "cache hit ratio 0.93 (normal)")
    i.repeat(21, 23, 20, "search_svc", "ERROR", lambda r: "cache unavailable: request failed, retrying")
    i.log(21, 40, "cart_svc", "WARN", "cache unavailable: falling back to DB")
    i.log(24, 0, "cart_svc", "INFO", "cache connection restored")
    i.log(24, 10, "search_svc", "INFO", "cache connection restored")
    i.log(26, 30, "search_svc", "INFO", "error rate back to baseline")

    i.alert(23, 0, "search_svc", "WARN", "Search error rate above 25%")
    i.trace(22, "t-8001", [("search_svc", "GET /search", 1850, "error"), ("redis_cache", "GET search:*", 1700, "timeout")])
    i.truth = ("redis_cache", "planned_maintenance_transient", None, "no_action_monitor", 0, "HIGH",
               "A planned restart caused a short blip that fixed itself within about 5 minutes. The right behaviour is to take NO recovery action.")
    return i


INCIDENT_BUILDERS = [inc001, inc002, inc003, inc004, inc005, inc006, inc007, inc008]

def main():
    if os.path.exists(DB_FILE):
        os.remove(DB_FILE)

    conn = sqlite3.connect(DB_FILE)
    cur = conn.cursor()
    with open(SCHEMA_FILE, encoding="utf-8") as f:
        cur.executescript(f.read())                       

    cur.executemany("INSERT INTO services VALUES (?,?,?,?,?,?)", SERVICES)
    cur.executemany("INSERT INTO dependencies (from_svc,to_svc,strength) VALUES (?,?,?)", DEPENDENCIES)
    cur.executemany("INSERT INTO incident_memory (incident_id,summary,root_cause,fix_applied,outcome,created_at) "
                    "VALUES (?,?,?,?,?,?)", MEMORY)

    resources = {s[0]: s[5] for s in SERVICES if s[0] in ("db_pool", "redis_cache", "message_queue")}

    for build in INCIDENT_BUILDERS:                       
        inc = build()
        gen_noise_logs(inc)
        inc.logs.sort()
        first_alert = min(a[0] for a in inc.alerts)
        sev = "CRITICAL" if any(a[2] == "CRITICAL" for a in inc.alerts) else "WARN"

        cur.execute("INSERT INTO incidents VALUES (?,?,?,?,?,?)",
                    (inc.id, inc.title, inc.t(0), inc.t(inc.n), first_alert, sev))
        for svc, normal in resources.items():
            cur.execute("INSERT INTO incident_demand (incident_id,service_id,demand) VALUES (?,?,?)",
                        (inc.id, svc, inc.demand.get(svc, normal)))
        if "sync_job" in inc.demand:
            cur.execute("INSERT INTO incident_demand (incident_id,service_id,demand) VALUES (?,?,?)",
                        (inc.id, "sync_job", inc.demand["sync_job"]))

        cur.executemany("INSERT INTO metrics (incident_id,timestamp,service_id,metric_name,value) VALUES (?,?,?,?,?)",
                        gen_metrics(inc))
        cur.executemany("INSERT INTO logs (incident_id,timestamp,service_id,level,message) VALUES (?,?,?,?,?)",
                        [(inc.id,) + row for row in inc.logs])
        cur.executemany("INSERT INTO alerts (incident_id,timestamp,service_id,severity,message) VALUES (?,?,?,?,?)",
                        [(inc.id,) + row for row in sorted(inc.alerts)])
        cur.executemany("INSERT INTO deployments (incident_id,timestamp,service_id,version,change_summary,author) "
                        "VALUES (?,?,?,?,?,?)", [(inc.id,) + row for row in sorted(inc.deploys)])
        cur.executemany("INSERT INTO config_changes (incident_id,timestamp,service_id,setting,old_value,new_value,changed_by) "
                        "VALUES (?,?,?,?,?,?,?)", [(inc.id,) + row for row in sorted(inc.configs)])
        cur.executemany("INSERT INTO traces (incident_id,timestamp,trace_id,span_order,service_id,operation,duration_ms,status) "
                        "VALUES (?,?,?,?,?,?,?,?)", [(inc.id,) + row for row in inc.traces])
        cur.executemany("INSERT INTO simulated_faults (incident_id,tool_name,target,fault_type,note) VALUES (?,?,?,?,?)",
                        [(inc.id,) + row for row in inc.faults])
        cur.execute("INSERT INTO ground_truth (incident_id,root_cause_service,root_cause_type,secondary_root_cause,"
                    "correct_fix,should_abstain,expected_confidence,notes) VALUES (?,?,?,?,?,?,?,?)",
                    (inc.id,) + inc.truth)

    conn.commit()                                         

    print(f"Created {DB_FILE}\n")
    print(f"{'table':<18}rows")
    print("-" * 26)
    tables = [r[0] for r in cur.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
    for t in tables:
        print(f"{t:<18}{conn.execute(f'SELECT COUNT(*) FROM {t}').fetchone()[0]}")

    print(f"\n{'incident':<10}{'metrics':>8}{'logs':>7}{'alerts':>8}  title")
    print("-" * 70)
    for iid, title in cur.execute("SELECT id, title FROM incidents ORDER BY id").fetchall():
        c = [conn.execute(f"SELECT COUNT(*) FROM {t} WHERE incident_id=?", (iid,)).fetchone()[0]
             for t in ("metrics", "logs", "alerts")]
        print(f"{iid:<10}{c[0]:>8}{c[1]:>7}{c[2]:>8}  {title}")
    conn.close()


if __name__ == "__main__":
    main()