-- HF-HR-001B: isolated HR foundation. No employee access grants in v1.
CREATE TABLE hr_workspaces (
 owner_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
 PRIMARY KEY(owner_id, workspace_id)
);
CREATE TABLE hr_departments (
 owner_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 department_id TEXT NOT NULL,
 name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
 PRIMARY KEY(owner_id, workspace_id, department_id),
 FOREIGN KEY(owner_id, workspace_id) REFERENCES hr_workspaces(owner_id, workspace_id)
);
CREATE TABLE hr_employees (
 owner_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 employee_id TEXT NOT NULL,
 department_id TEXT,
 display_name TEXT NOT NULL CHECK(length(trim(display_name)) BETWEEN 1 AND 120),
 job_title TEXT NOT NULL DEFAULT '' CHECK(length(job_title)<=120),
 status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','active','inactive')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
 PRIMARY KEY(owner_id, workspace_id, employee_id),
 FOREIGN KEY(owner_id, workspace_id) REFERENCES hr_workspaces(owner_id, workspace_id),
 FOREIGN KEY(owner_id, workspace_id, department_id) REFERENCES hr_departments(owner_id, workspace_id, department_id)
);
CREATE TABLE hr_onboarding_tasks (
 owner_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 employee_id TEXT NOT NULL,
 title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 200),
 completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0,1)),
 PRIMARY KEY(owner_id, workspace_id, task_id),
 FOREIGN KEY(owner_id, workspace_id, employee_id) REFERENCES hr_employees(owner_id, workspace_id, employee_id)
);
CREATE TABLE hr_audit_events (
 owner_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 event_id TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('workspace_created','department_created','employee_created','employee_updated','onboarding_created','onboarding_updated')),
 target_id TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(owner_id, workspace_id, event_id),
 FOREIGN KEY(owner_id, workspace_id) REFERENCES hr_workspaces(owner_id, workspace_id)
);
