CREATE TABLE services (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  type        TEXT,
  criticality REAL,
  capacity    REAL,
  demand      REAL
);

CREATE TABLE dependencies (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  from_svc  TEXT NOT NULL,
  to_svc    TEXT NOT NULL,
  strength  REAL NOT NULL,
  FOREIGN KEY (from_svc) REFERENCES services(id),
  FOREIGN KEY (to_svc)   REFERENCES services(id)
);

CREATE TABLE incidents (
  id             TEXT PRIMARY KEY,
  title          TEXT NOT NULL,
  started_at     TEXT NOT NULL, 
  ended_at       TEXT NOT NULL,   
  first_alert_at TEXT,
  severity       TEXT            
);

CREATE TABLE incident_demand (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id TEXT NOT NULL,
  service_id  TEXT NOT NULL,
  demand      REAL NOT NULL,
  FOREIGN KEY (incident_id) REFERENCES incidents(id),
  FOREIGN KEY (service_id)  REFERENCES services(id)
);

CREATE TABLE metrics (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id  TEXT NOT NULL,
  timestamp    TEXT NOT NULL,
  service_id   TEXT NOT NULL,
  metric_name  TEXT NOT NULL,    
  value        REAL NOT NULL,
  FOREIGN KEY (service_id) REFERENCES services(id)
);

CREATE TABLE logs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id  TEXT NOT NULL,
  timestamp    TEXT NOT NULL,
  service_id   TEXT NOT NULL,
  level        TEXT NOT NULL,     
  message      TEXT NOT NULL,
  FOREIGN KEY (service_id) REFERENCES services(id)
);

CREATE TABLE alerts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id  TEXT NOT NULL,
  timestamp    TEXT NOT NULL,
  service_id   TEXT NOT NULL,
  severity     TEXT,
  message      TEXT NOT NULL
);

CREATE TABLE deployments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id     TEXT NOT NULL,
  timestamp       TEXT NOT NULL,
  service_id      TEXT NOT NULL,
  version         TEXT NOT NULL,
  change_summary  TEXT,
  author          TEXT,
  FOREIGN KEY (service_id) REFERENCES services(id)
);

CREATE TABLE config_changes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id  TEXT NOT NULL,
  timestamp    TEXT NOT NULL,
  service_id   TEXT NOT NULL,
  setting      TEXT NOT NULL,
  old_value    TEXT,
  new_value    TEXT,
  changed_by   TEXT,
  FOREIGN KEY (service_id) REFERENCES services(id)
);

CREATE TABLE traces (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id  TEXT NOT NULL,
  timestamp    TEXT NOT NULL,
  trace_id     TEXT NOT NULL,
  span_order   INTEGER NOT NULL,
  service_id   TEXT NOT NULL,
  operation    TEXT NOT NULL,
  duration_ms  REAL NOT NULL,
  status       TEXT,              
  FOREIGN KEY (service_id) REFERENCES services(id)
);

CREATE TABLE incident_memory (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id   TEXT NOT NULL,
  summary       TEXT NOT NULL,
  root_cause    TEXT NOT NULL,
  fix_applied   TEXT,
  outcome       TEXT,
  created_at    TEXT
);

CREATE TABLE simulated_faults (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id  TEXT NOT NULL,
  tool_name    TEXT NOT NULL,     
  target       TEXT NOT NULL,     
  fault_type   TEXT NOT NULL,     
  note         TEXT
);

CREATE TABLE ground_truth (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id           TEXT NOT NULL,
  root_cause_service    TEXT NOT NULL,  
  root_cause_type       TEXT NOT NULL,
  secondary_root_cause  TEXT,
  correct_fix           TEXT NOT NULL,
  should_abstain        INTEGER NOT NULL,  
  expected_confidence   TEXT,              
  notes                 TEXT,
  FOREIGN KEY (incident_id) REFERENCES incidents(id)
);

CREATE INDEX idx_metrics_inc  ON metrics(incident_id, service_id, metric_name);
CREATE INDEX idx_logs_inc     ON logs(incident_id, service_id);
CREATE INDEX idx_alerts_inc   ON alerts(incident_id);
CREATE INDEX idx_deploy_inc   ON deployments(incident_id);
CREATE INDEX idx_config_inc   ON config_changes(incident_id);
CREATE INDEX idx_traces_inc   ON traces(incident_id, trace_id);