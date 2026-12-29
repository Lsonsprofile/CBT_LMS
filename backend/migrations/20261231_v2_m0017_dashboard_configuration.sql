-- KidsTech: database-driven dashboard configuration.
-- Additive migration. Does not replace existing dashboard APIs or business tables.
-- Dashboard configuration is metadata only: widgets resolve through a backend
-- registry; no SQL or executable frontend code is stored in these records.

BEGIN;

CREATE UNIQUE INDEX roles_id_key_dashboard_unique
  ON public.roles (id, key);

CREATE TABLE public.dashboard_layouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID REFERENCES public.schools(id) ON DELETE CASCADE,
  role_id UUID NOT NULL,
  role_key TEXT NOT NULL
    CHECK (role_key IN ('platform_admin', 'school_admin', 'teacher', 'student')),
  layout_key TEXT NOT NULL
    CHECK (layout_key ~ '^[a-z][a-z0-9_-]{1,79}$'),
  name VARCHAR(120) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_template BOOLEAN NOT NULL DEFAULT FALSE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  layout_config JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(layout_config) = 'object'),
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT dashboard_layout_role_fk
    FOREIGN KEY (role_id, role_key)
    REFERENCES public.roles(id, key) ON DELETE RESTRICT,
  CONSTRAINT dashboard_layout_scope_check CHECK (
    (role_key = 'platform_admin' AND school_id IS NULL AND is_template = FALSE)
    OR
    (role_key IN ('school_admin', 'teacher', 'student')
      AND ((school_id IS NULL AND is_template = TRUE)
        OR (school_id IS NOT NULL AND is_template = FALSE)))
  ),
  CONSTRAINT dashboard_layout_default_template_check CHECK (
    NOT is_default OR is_template = FALSE
  ),
  CONSTRAINT dashboard_layout_id_school_unique UNIQUE (id, school_id)
);

CREATE UNIQUE INDEX dashboard_layout_template_role_unique
  ON public.dashboard_layouts (role_key, layout_key)
  WHERE is_template = TRUE;

CREATE UNIQUE INDEX dashboard_layout_school_role_unique
  ON public.dashboard_layouts (school_id, role_key, layout_key)
  WHERE school_id IS NOT NULL;

CREATE UNIQUE INDEX dashboard_layout_platform_key_unique
  ON public.dashboard_layouts (layout_key)
  WHERE role_key = 'platform_admin';

CREATE UNIQUE INDEX dashboard_layout_one_school_default_per_role
  ON public.dashboard_layouts (school_id, role_key)
  WHERE is_default = TRUE AND school_id IS NOT NULL;

CREATE UNIQUE INDEX dashboard_layout_one_global_default_per_role
  ON public.dashboard_layouts (role_key)
  WHERE is_default = TRUE AND school_id IS NULL;

CREATE INDEX dashboard_layout_active_lookup_idx
  ON public.dashboard_layouts (school_id, role_key, is_active)
  WHERE is_active = TRUE;

CREATE TABLE public.dashboard_navigation_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  layout_id UUID NOT NULL REFERENCES public.dashboard_layouts(id) ON DELETE CASCADE,
  parent_id UUID,
  item_key TEXT NOT NULL CHECK (item_key ~ '^[a-z][a-z0-9_.-]{1,99}$'),
  label VARCHAR(100) NOT NULL,
  icon_key VARCHAR(80),
  route_key VARCHAR(120) NOT NULL
    CHECK (route_key ~ '^[a-z][a-z0-9_.-]{1,119}$'),
  position INTEGER NOT NULL DEFAULT 0,
  is_visible BOOLEAN NOT NULL DEFAULT TRUE,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  permission_key TEXT REFERENCES public.permissions(key) ON DELETE RESTRICT,
  item_config JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(item_config) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT dashboard_navigation_layout_item_unique UNIQUE (layout_id, item_key),
  CONSTRAINT dashboard_navigation_id_layout_unique UNIQUE (id, layout_id),
  CONSTRAINT dashboard_navigation_parent_same_layout_fk
    FOREIGN KEY (parent_id, layout_id)
    REFERENCES public.dashboard_navigation_items(id, layout_id)
    ON DELETE CASCADE,
  CONSTRAINT dashboard_navigation_no_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE INDEX dashboard_navigation_layout_order_idx
  ON public.dashboard_navigation_items (layout_id, parent_id, position, item_key);

CREATE TABLE public.dashboard_sections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  layout_id UUID NOT NULL REFERENCES public.dashboard_layouts(id) ON DELETE CASCADE,
  section_key TEXT NOT NULL CHECK (section_key ~ '^[a-z][a-z0-9_.-]{1,99}$'),
  title VARCHAR(120) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  columns SMALLINT NOT NULL DEFAULT 12 CHECK (columns BETWEEN 1 AND 12),
  is_visible BOOLEAN NOT NULL DEFAULT TRUE,
  section_config JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(section_config) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT dashboard_sections_layout_key_unique UNIQUE (layout_id, section_key),
  CONSTRAINT dashboard_sections_id_layout_unique UNIQUE (id, layout_id)
);

CREATE INDEX dashboard_sections_layout_order_idx
  ON public.dashboard_sections (layout_id, position, section_key);

CREATE TABLE public.dashboard_widgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL,
  layout_id UUID NOT NULL,
  widget_key TEXT NOT NULL CHECK (widget_key ~ '^[a-z][a-z0-9_.-]{1,99}$'),
  widget_type TEXT NOT NULL
    CHECK (widget_type IN ('metric', 'chart', 'table', 'list', 'calendar', 'progress', 'quick_actions')),
  title VARCHAR(120) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  data_source_key TEXT NOT NULL
    CHECK (data_source_key ~ '^[a-z][a-z0-9_.-]{1,119}$'),
  permission_key TEXT REFERENCES public.permissions(key) ON DELETE RESTRICT,
  position INTEGER NOT NULL DEFAULT 0,
  width SMALLINT NOT NULL DEFAULT 4 CHECK (width BETWEEN 1 AND 12),
  is_visible BOOLEAN NOT NULL DEFAULT TRUE,
  refresh_seconds INTEGER CHECK (refresh_seconds IS NULL OR refresh_seconds BETWEEN 15 AND 86400),
  widget_config JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(widget_config) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT dashboard_widgets_section_layout_fk
    FOREIGN KEY (section_id, layout_id)
    REFERENCES public.dashboard_sections(id, layout_id)
    ON DELETE CASCADE,
  CONSTRAINT dashboard_widgets_layout_key_unique UNIQUE (layout_id, widget_key)
);

CREATE INDEX dashboard_widgets_section_order_idx
  ON public.dashboard_widgets (section_id, position, widget_key);

CREATE INDEX dashboard_widgets_source_idx
  ON public.dashboard_widgets (data_source_key);

CREATE TABLE public.dashboard_user_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  membership_id UUID NOT NULL,
  school_id UUID REFERENCES public.schools(id) ON DELETE CASCADE,
  layout_id UUID NOT NULL REFERENCES public.dashboard_layouts(id) ON DELETE CASCADE,
  CONSTRAINT dashboard_preferences_membership_user_fk
    FOREIGN KEY (membership_id, user_id)
    REFERENCES public.school_memberships(id, user_id) ON DELETE CASCADE,
  preferences JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(preferences) = 'object'),
  hidden_widget_keys JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(hidden_widget_keys) = 'array'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX dashboard_user_preferences_school_unique
  ON public.dashboard_user_preferences (user_id, school_id, layout_id)
  WHERE school_id IS NOT NULL;

CREATE UNIQUE INDEX dashboard_user_preferences_global_unique
  ON public.dashboard_user_preferences (user_id, layout_id)
  WHERE school_id IS NULL;

CREATE INDEX dashboard_user_preferences_user_idx
  ON public.dashboard_user_preferences (user_id, school_id);

-- Configuration permissions are explicit and assigned only to the two
-- administrator roles. Widget visibility never grants data access.
INSERT INTO public.permissions (key, module, action, description)
VALUES
  ('dashboard.configure', 'dashboard', 'configure',
   'Configure dashboard layouts for the authenticated school'),
  ('platform.dashboard.configure', 'platform.dashboard', 'configure',
   'Configure global Platform Admin dashboard layouts')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
  FROM public.roles AS role
  JOIN public.permissions AS permission
    ON permission.key = CASE role.key
      WHEN 'school_admin' THEN 'dashboard.configure'
      WHEN 'platform_admin' THEN 'platform.dashboard.configure'
    END
 WHERE role.school_id IS NULL
   AND role.key IN ('school_admin', 'platform_admin')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Seed empty default layout records. Navigation and widget records are added
-- by the dashboard configuration/API rollout after route and data-source
-- registries are implemented.
INSERT INTO public.dashboard_layouts
  (role_id, school_id, role_key, layout_key, name, description, is_template, is_default)
SELECT role.id, seed.school_id, seed.role_key, seed.layout_key, seed.name,
       seed.description, seed.is_template, seed.is_default
  FROM (VALUES
    (NULL::UUID, 'platform_admin', 'platform-default', 'Platform Admin Dashboard',
     'Global platform administration workspace', FALSE, TRUE),
    (NULL::UUID, 'school_admin', 'school-admin-default', 'School Admin Dashboard',
     'Default school administration workspace template', TRUE, FALSE),
    (NULL::UUID, 'teacher', 'teacher-default', 'Teacher Dashboard',
     'Default teacher workspace template', TRUE, FALSE),
    (NULL::UUID, 'student', 'student-default', 'Student Dashboard',
     'Default student workspace template', TRUE, FALSE)
  ) AS seed(school_id, role_key, layout_key, name, description, is_template, is_default)
  JOIN public.roles AS role
    ON role.key = seed.role_key
   AND role.school_id IS NULL
ON CONFLICT DO NOTHING;

-- All configuration tables use forced RLS. The app role has SQL privileges,
-- but policies restrict records to the authenticated membership context.
ALTER TABLE public.dashboard_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_layouts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_navigation_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_navigation_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_sections FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_widgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_widgets FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_user_preferences FORCE ROW LEVEL SECURITY;

CREATE POLICY p_dashboard_layout_read ON public.dashboard_layouts
  FOR SELECT TO kidstech_app, app_api
  USING (
    (role_key = app.current_role_key()
      AND is_template = TRUE)
    OR
    (school_id = app.current_school_id()
      AND role_key = app.current_role_key()
      AND app.is_member_of(school_id))
    OR
    (school_id = app.current_school_id()
      AND app.current_role_key() = 'school_admin'
      AND app.is_member_of(school_id)
      AND app.has_current_permission('dashboard.configure'))
    OR
    (school_id IS NULL
      AND is_template = TRUE
      AND (
        (app.current_role_key() = 'school_admin'
          AND app.has_current_permission('dashboard.configure'))
        OR
        (app.current_role_key() = 'platform_admin'
          AND app.has_current_permission('platform.dashboard.configure'))
      ))
    OR
    (role_key = 'platform_admin'
      AND school_id IS NULL
      AND app.current_role_key() = 'platform_admin')
  );

CREATE POLICY p_dashboard_layout_insert ON public.dashboard_layouts
  FOR INSERT TO kidstech_app, app_api
  WITH CHECK (
    (school_id = app.current_school_id()
      AND role_key IN ('school_admin', 'teacher', 'student')
      AND app.current_role_key() = 'school_admin'
      AND app.is_member_of(school_id)
      AND app.has_current_permission('dashboard.configure'))
    OR
    (school_id IS NULL
      AND role_key = 'platform_admin'
      AND app.current_role_key() = 'platform_admin'
      AND app.has_current_permission('platform.dashboard.configure'))
    OR
    (school_id IS NULL
      AND is_template = TRUE
      AND app.current_role_key() = 'platform_admin'
      AND app.has_current_permission('platform.dashboard.configure'))
  );

CREATE POLICY p_dashboard_layout_update ON public.dashboard_layouts
  FOR UPDATE TO kidstech_app, app_api
  USING (
    (school_id = app.current_school_id()
      AND role_key IN ('school_admin', 'teacher', 'student')
      AND app.current_role_key() = 'school_admin'
      AND app.is_member_of(school_id)
      AND app.has_current_permission('dashboard.configure'))
    OR
    (school_id IS NULL
      AND app.current_role_key() = 'platform_admin'
      AND app.has_current_permission('platform.dashboard.configure'))
  )
  WITH CHECK (
    (school_id = app.current_school_id()
      AND role_key IN ('school_admin', 'teacher', 'student')
      AND app.current_role_key() = 'school_admin'
      AND app.is_member_of(school_id)
      AND app.has_current_permission('dashboard.configure'))
    OR
    (school_id IS NULL
      AND app.current_role_key() = 'platform_admin'
      AND app.has_current_permission('platform.dashboard.configure'))
  );

CREATE POLICY p_dashboard_layout_delete ON public.dashboard_layouts
  FOR DELETE TO kidstech_app, app_api
  USING (
    (school_id = app.current_school_id()
      AND role_key IN ('school_admin', 'teacher', 'student')
      AND app.current_role_key() = 'school_admin'
      AND app.is_member_of(school_id)
      AND app.has_current_permission('dashboard.configure'))
    OR
    (school_id IS NULL
      AND app.current_role_key() = 'platform_admin'
      AND app.has_current_permission('platform.dashboard.configure'))
  );

-- Shared child-table policies resolve authority through the parent layout.
CREATE POLICY p_dashboard_navigation_read ON public.dashboard_navigation_items
  FOR SELECT TO kidstech_app, app_api
  USING (EXISTS (
    SELECT 1 FROM public.dashboard_layouts AS layout
     WHERE layout.id = layout_id
       AND (
         (layout.role_key = app.current_role_key()
           AND (layout.is_template = TRUE
             OR layout.school_id = app.current_school_id()
             OR (layout.school_id IS NULL AND layout.role_key = 'platform_admin'
                 AND app.current_role_key() = 'platform_admin')))
         OR
         (layout.school_id = app.current_school_id()
           AND app.current_role_key() = 'school_admin'
           AND app.has_current_permission('dashboard.configure'))
         OR
         (layout.school_id IS NULL AND layout.is_template = TRUE
           AND (
             (app.current_role_key() = 'school_admin'
               AND app.has_current_permission('dashboard.configure'))
             OR
             (app.current_role_key() = 'platform_admin'
               AND app.has_current_permission('platform.dashboard.configure'))
           ))
       )
  ));

CREATE POLICY p_dashboard_navigation_manage ON public.dashboard_navigation_items
  FOR ALL TO kidstech_app, app_api
  USING (EXISTS (
    SELECT 1 FROM public.dashboard_layouts AS layout
     WHERE layout.id = layout_id
       AND (
         (layout.school_id = app.current_school_id()
           AND app.current_role_key() = 'school_admin'
           AND app.has_current_permission('dashboard.configure'))
         OR
         (layout.school_id IS NULL
           AND app.current_role_key() = 'platform_admin'
           AND app.has_current_permission('platform.dashboard.configure'))
       )
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.dashboard_layouts AS layout
     WHERE layout.id = layout_id
       AND (
         (layout.school_id = app.current_school_id()
           AND app.current_role_key() = 'school_admin'
           AND app.has_current_permission('dashboard.configure'))
         OR
         (layout.school_id IS NULL
           AND app.current_role_key() = 'platform_admin'
           AND app.has_current_permission('platform.dashboard.configure'))
       )
  ));

CREATE POLICY p_dashboard_sections_read ON public.dashboard_sections
  FOR SELECT TO kidstech_app, app_api
  USING (EXISTS (
    SELECT 1 FROM public.dashboard_layouts AS layout
     WHERE layout.id = layout_id
       AND (
         (layout.role_key = app.current_role_key()
           AND (layout.is_template = TRUE
             OR layout.school_id = app.current_school_id()
             OR (layout.school_id IS NULL AND layout.role_key = 'platform_admin'
                 AND app.current_role_key() = 'platform_admin')))
         OR
         (layout.school_id = app.current_school_id()
           AND app.current_role_key() = 'school_admin'
           AND app.has_current_permission('dashboard.configure'))
         OR
         (layout.school_id IS NULL AND layout.is_template = TRUE
           AND (
             (app.current_role_key() = 'school_admin'
               AND app.has_current_permission('dashboard.configure'))
             OR
             (app.current_role_key() = 'platform_admin'
               AND app.has_current_permission('platform.dashboard.configure'))
           ))
       )
  ));

CREATE POLICY p_dashboard_sections_manage ON public.dashboard_sections
  FOR ALL TO kidstech_app, app_api
  USING (EXISTS (
    SELECT 1 FROM public.dashboard_layouts AS layout
     WHERE layout.id = layout_id
       AND (
         (layout.school_id = app.current_school_id()
           AND app.current_role_key() = 'school_admin'
           AND app.has_current_permission('dashboard.configure'))
         OR
         (layout.school_id IS NULL
           AND app.current_role_key() = 'platform_admin'
           AND app.has_current_permission('platform.dashboard.configure'))
       )
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.dashboard_layouts AS layout
     WHERE layout.id = layout_id
       AND (
         (layout.school_id = app.current_school_id()
           AND app.current_role_key() = 'school_admin'
           AND app.has_current_permission('dashboard.configure'))
         OR
         (layout.school_id IS NULL
           AND app.current_role_key() = 'platform_admin'
           AND app.has_current_permission('platform.dashboard.configure'))
       )
  ));

CREATE POLICY p_dashboard_widgets_read ON public.dashboard_widgets
  FOR SELECT TO kidstech_app, app_api
  USING (EXISTS (
    SELECT 1 FROM public.dashboard_layouts AS layout
     WHERE layout.id = layout_id
       AND (
         (layout.role_key = app.current_role_key()
           AND (layout.is_template = TRUE
             OR layout.school_id = app.current_school_id()
             OR (layout.school_id IS NULL AND layout.role_key = 'platform_admin'
                 AND app.current_role_key() = 'platform_admin')))
         OR
         (layout.school_id = app.current_school_id()
           AND app.current_role_key() = 'school_admin'
           AND app.has_current_permission('dashboard.configure'))
         OR
         (layout.school_id IS NULL AND layout.is_template = TRUE
           AND (
             (app.current_role_key() = 'school_admin'
               AND app.has_current_permission('dashboard.configure'))
             OR
             (app.current_role_key() = 'platform_admin'
               AND app.has_current_permission('platform.dashboard.configure'))
           ))
       )
  ));

CREATE POLICY p_dashboard_widgets_manage ON public.dashboard_widgets
  FOR ALL TO kidstech_app, app_api
  USING (EXISTS (
    SELECT 1 FROM public.dashboard_layouts AS layout
     WHERE layout.id = layout_id
       AND (
         (layout.school_id = app.current_school_id()
           AND app.current_role_key() = 'school_admin'
           AND app.has_current_permission('dashboard.configure'))
         OR
         (layout.school_id IS NULL
           AND app.current_role_key() = 'platform_admin'
           AND app.has_current_permission('platform.dashboard.configure'))
       )
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.dashboard_layouts AS layout
     WHERE layout.id = layout_id
       AND (
         (layout.school_id = app.current_school_id()
           AND app.current_role_key() = 'school_admin'
           AND app.has_current_permission('dashboard.configure'))
         OR
         (layout.school_id IS NULL
           AND app.current_role_key() = 'platform_admin'
           AND app.has_current_permission('platform.dashboard.configure'))
       )
  ));

CREATE POLICY p_dashboard_preferences_self ON public.dashboard_user_preferences
  FOR ALL TO kidstech_app, app_api
  USING (
    dashboard_user_preferences.user_id = app.current_user_id()
    AND dashboard_user_preferences.membership_id =
        NULLIF(current_setting('app.current_membership_id', TRUE), '')::UUID
    AND dashboard_user_preferences.school_id IS NOT DISTINCT FROM app.current_school_id()
    AND (dashboard_user_preferences.school_id IS NULL
      OR app.is_member_of(dashboard_user_preferences.school_id))
  )
  WITH CHECK (
    dashboard_user_preferences.user_id = app.current_user_id()
    AND dashboard_user_preferences.membership_id =
        NULLIF(current_setting('app.current_membership_id', TRUE), '')::UUID
    AND dashboard_user_preferences.school_id IS NOT DISTINCT FROM app.current_school_id()
    AND (dashboard_user_preferences.school_id IS NULL
      OR app.is_member_of(dashboard_user_preferences.school_id))
    AND EXISTS (
      SELECT 1 FROM public.dashboard_layouts AS layout
       WHERE layout.id = dashboard_user_preferences.layout_id
         AND layout.role_key = app.current_role_key()
         AND (layout.is_template = TRUE
           OR layout.school_id IS NOT DISTINCT FROM dashboard_user_preferences.school_id)
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.dashboard_layouts,
     public.dashboard_navigation_items,
     public.dashboard_sections,
     public.dashboard_widgets,
     public.dashboard_user_preferences
  TO kidstech_app, app_api;

COMMENT ON TABLE public.dashboard_layouts IS
  'Role-aware dashboard layouts. School roles can fall back to global templates; school overrides are tenant-scoped.';
COMMENT ON TABLE public.dashboard_navigation_items IS
  'Database-configured navigation entries referencing frontend-registered route keys, never arbitrary URLs.';
COMMENT ON TABLE public.dashboard_sections IS
  'Ordered dashboard sections belonging to a layout.';
COMMENT ON TABLE public.dashboard_widgets IS
  'Widget metadata bound to backend-registered data-source keys; widget configuration cannot execute SQL.';
COMMENT ON TABLE public.dashboard_user_preferences IS
  'Per-user display preferences. Preferences cannot grant permissions or expand data visibility.';

COMMIT;
