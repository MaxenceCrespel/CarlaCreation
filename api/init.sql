-- Bootstrap schema + seed data for a fresh database. Executed automatically
-- by the official Postgres image on first container start (mounted into
-- /docker-entrypoint-initdb.d/ in docker-compose.yml) — only ever runs
-- once, against an empty data volume, so DROP TABLE IF EXISTS here is just
-- defensive, not a "wipes your data on every restart" risk.
--
-- This mirrors api/src/database/migrations/*-InitSchema.ts exactly (same
-- columns/types/indexes) — that TypeORM migration remains the source of
-- truth for schema *changes* over time; this file is only the fast,
-- one-command bootstrap path for a brand new database (Docker, or a local
-- Postgres you're setting up by hand).

DROP TABLE IF EXISTS client_messages;
DROP TABLE IF EXISTS client_tokens;
DROP TABLE IF EXISTS loyalty_points;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS quiet_day_notifications;
DROP TABLE IF EXISTS page_views;
DROP TABLE IF EXISTS expenses;
DROP TABLE IF EXISTS invoice_items;
DROP TABLE IF EXISTS invoices;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS push_subscriptions;
DROP TABLE IF EXISTS travel_fee_tiers;
DROP TABLE IF EXISTS app_settings;
DROP TABLE IF EXISTS daily_hours_ranges;
DROP TABLE IF EXISTS daily_hours;
DROP TABLE IF EXISTS reviews;
DROP TABLE IF EXISTS contact_messages;
DROP TABLE IF EXISTS gallery;
DROP TABLE IF EXISTS reservation_addons;
DROP TABLE IF EXISTS reservations;
DROP TABLE IF EXISTS promotions;
DROP TABLE IF EXISTS service_addons;
DROP TABLE IF EXISTS services;
DROP TABLE IF EXISTS service_categories;
DROP TABLE IF EXISTS clients;
DROP TABLE IF EXISTS admins;

CREATE TABLE
    IF NOT EXISTS admins (
        id SERIAL PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        calendar_token TEXT UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE TABLE
    IF NOT EXISTS clients (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        first_name TEXT,
        last_name TEXT,
        normalized_name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        password_hash TEXT,
        birthdate TEXT,
        referral_code TEXT UNIQUE,
        referred_by_client_id INTEGER REFERENCES clients (id) ON DELETE SET NULL,
        referral_rewarded_at TIMESTAMPTZ,
        birthday_reward_year INTEGER,
        email_verified_at TIMESTAMPTZ,
        last_login_at TIMESTAMPTZ,
        purge_warned_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE INDEX IF NOT EXISTS "IDX_clients_normalized_name" ON clients (normalized_name);

CREATE TABLE
    IF NOT EXISTS loyalty_points (
        id SERIAL PRIMARY KEY,
        client_id INTEGER NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
        points INTEGER NOT NULL,
        reason TEXT NOT NULL,
        dedupe_key TEXT UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE INDEX IF NOT EXISTS "IDX_loyalty_points_client_id" ON loyalty_points (client_id);

CREATE TABLE
    IF NOT EXISTS client_tokens (
        id SERIAL PRIMARY KEY,
        client_id INTEGER NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE INDEX IF NOT EXISTS "IDX_client_tokens_client_id" ON client_tokens (client_id);

CREATE TABLE
    IF NOT EXISTS push_subscriptions (
        id SERIAL PRIMARY KEY,
        admin_id INTEGER NOT NULL REFERENCES admins (id) ON DELETE CASCADE,
        endpoint TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE UNIQUE INDEX IF NOT EXISTS "IDX_push_subscriptions_endpoint" ON push_subscriptions (endpoint);

CREATE INDEX IF NOT EXISTS "IDX_push_subscriptions_admin_id" ON push_subscriptions (admin_id);

CREATE TABLE
    IF NOT EXISTS products (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        unit TEXT NOT NULL DEFAULT 'unité',
        quantity NUMERIC(10, 2) NOT NULL DEFAULT 0,
        low_stock_threshold NUMERIC(10, 2) NOT NULL DEFAULT 0,
        purchase_price_cents INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE TABLE
    IF NOT EXISTS expenses (
        id SERIAL PRIMARY KEY,
        expense_date DATE NOT NULL,
        category TEXT NOT NULL DEFAULT 'Autre',
        description TEXT NOT NULL DEFAULT '',
        amount_cents INTEGER NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE INDEX IF NOT EXISTS "IDX_expenses_expense_date" ON expenses (expense_date);

CREATE TABLE
    IF NOT EXISTS service_categories (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        sort_order INTEGER NOT NULL DEFAULT 0,
        parent_id INTEGER REFERENCES service_categories (id)
    );

CREATE INDEX IF NOT EXISTS "IDX_service_categories_parent_id" ON service_categories (parent_id);

INSERT INTO service_categories (id, name, sort_order) VALUES (1, 'Coiffure', 0), (2, 'Ongles', 1);

SELECT setval('service_categories_id_seq', 2);

CREATE TABLE
    IF NOT EXISTS services (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        category_id INTEGER NOT NULL REFERENCES service_categories (id),
        duration_minutes INTEGER NOT NULL,
        price_cents INTEGER NOT NULL,
        active BOOLEAN NOT NULL DEFAULT true
    );

CREATE INDEX IF NOT EXISTS "IDX_services_category_id" ON services (category_id);

CREATE TABLE
    IF NOT EXISTS service_addons (
        id SERIAL PRIMARY KEY,
        service_id INTEGER NOT NULL REFERENCES services (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        extra_price_cents INTEGER NOT NULL DEFAULT 0,
        extra_duration_minutes INTEGER NOT NULL DEFAULT 0,
        active BOOLEAN NOT NULL DEFAULT true
    );

CREATE INDEX IF NOT EXISTS "IDX_service_addons_service_id" ON service_addons (service_id);

CREATE TABLE
    IF NOT EXISTS promotions (
        id SERIAL PRIMARY KEY,
        label TEXT NOT NULL,
        discount_percent INTEGER NOT NULL,
        requires_code BOOLEAN NOT NULL DEFAULT false,
        code TEXT,
        active BOOLEAN NOT NULL DEFAULT true,
        client_id INTEGER,
        used_at TIMESTAMPTZ,
        single_use BOOLEAN NOT NULL DEFAULT false,
        discount_cents INTEGER,
        expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE INDEX IF NOT EXISTS "IDX_promotions_code" ON promotions (code);

CREATE TABLE
    IF NOT EXISTS reservations (
        id SERIAL PRIMARY KEY,
        group_id TEXT,
        service_id INTEGER NOT NULL REFERENCES services (id),
        client_name TEXT NOT NULL,
        client_email TEXT NOT NULL,
        client_phone TEXT NOT NULL,
        reservation_date TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        reminder_sent BOOLEAN NOT NULL DEFAULT false,
        at_client_home BOOLEAN NOT NULL DEFAULT false,
        client_address TEXT,
        travel_distance_km NUMERIC(6, 2),
        travel_duration_minutes INTEGER,
        travel_fee_cents INTEGER,
        client_id INTEGER REFERENCES clients (id) ON DELETE SET NULL,
        promotion_id INTEGER REFERENCES promotions (id) ON DELETE SET NULL,
        reward_code_id INTEGER REFERENCES promotions (id) ON DELETE SET NULL,
        source VARCHAR(30),
        discount_percent INTEGER NOT NULL DEFAULT 0,
        discount_cents INTEGER NOT NULL DEFAULT 0,
        cancellation_reason TEXT,
        paid_on_site BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE INDEX IF NOT EXISTS "IDX_reservations_reservation_date" ON reservations (reservation_date);

CREATE INDEX IF NOT EXISTS "IDX_reservations_group_id" ON reservations (group_id);

CREATE INDEX IF NOT EXISTS "IDX_reservations_client_id" ON reservations (client_id);

CREATE TABLE
    IF NOT EXISTS invoices (
        id SERIAL PRIMARY KEY,
        number TEXT NOT NULL,
        reservation_id INTEGER REFERENCES reservations (id) ON DELETE SET NULL,
        client_name TEXT NOT NULL,
        client_email TEXT NOT NULL DEFAULT '',
        client_phone TEXT NOT NULL DEFAULT '',
        client_address TEXT NOT NULL DEFAULT '',
        issue_date DATE NOT NULL,
        status TEXT NOT NULL DEFAULT 'unpaid',
        payment_method TEXT,
        paid_at TIMESTAMPTZ,
        total_cents INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        legal_mentions TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE UNIQUE INDEX IF NOT EXISTS "IDX_invoices_number" ON invoices (number);

CREATE INDEX IF NOT EXISTS "IDX_invoices_reservation_id" ON invoices (reservation_id);

CREATE TABLE
    IF NOT EXISTS invoice_items (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
        description TEXT NOT NULL,
        quantity NUMERIC(10, 2) NOT NULL DEFAULT 1,
        unit_price_cents INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0
    );

CREATE INDEX IF NOT EXISTS "IDX_invoice_items_invoice_id" ON invoice_items (invoice_id);

CREATE TABLE
    IF NOT EXISTS reservation_addons (
        id SERIAL PRIMARY KEY,
        reservation_id INTEGER NOT NULL REFERENCES reservations (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        extra_price_cents INTEGER NOT NULL DEFAULT 0,
        extra_duration_minutes INTEGER NOT NULL DEFAULT 0
    );

CREATE INDEX IF NOT EXISTS "IDX_reservation_addons_reservation_id" ON reservation_addons (reservation_id);

CREATE TABLE
    IF NOT EXISTS gallery (
        id SERIAL PRIMARY KEY,
        url TEXT NOT NULL,
        before_url TEXT,
        alt_text TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_upload BOOLEAN NOT NULL DEFAULT false,
        category_id INTEGER REFERENCES service_categories (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE INDEX IF NOT EXISTS "IDX_gallery_category_id" ON gallery (category_id);

CREATE TABLE
    IF NOT EXISTS contact_messages (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        message TEXT NOT NULL,
        is_read BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE TABLE
    IF NOT EXISTS reviews (
        id SERIAL PRIMARY KEY,
        client_name TEXT NOT NULL,
        rating INTEGER NOT NULL,
        comment TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        admin_reply TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE INDEX IF NOT EXISTS "IDX_reviews_status" ON reviews (status);

CREATE TABLE
    IF NOT EXISTS daily_hours (
        date TEXT PRIMARY KEY,
        is_closed BOOLEAN NOT NULL DEFAULT false
    );

CREATE TABLE
    IF NOT EXISTS daily_hours_ranges (
        id SERIAL PRIMARY KEY,
        date TEXT NOT NULL REFERENCES daily_hours (date) ON DELETE CASCADE,
        open_time TEXT NOT NULL,
        close_time TEXT NOT NULL
    );

CREATE INDEX IF NOT EXISTS "IDX_daily_hours_ranges_date" ON daily_hours_ranges (date);

CREATE TABLE
    IF NOT EXISTS app_settings (
        id INTEGER PRIMARY KEY DEFAULT 1,
        travel_buffer_minutes INTEGER NOT NULL DEFAULT 30,
        travel_fee_fallback_cents INTEGER NOT NULL DEFAULT 200,
        refund_deadline_hours INTEGER NOT NULL DEFAULT 48,
        birthday_discount_percent INTEGER NOT NULL DEFAULT 10
    );

INSERT INTO app_settings (id, travel_buffer_minutes, travel_fee_fallback_cents, refund_deadline_hours, birthday_discount_percent)
VALUES (1, 30, 200, 48, 10);

CREATE TABLE
    IF NOT EXISTS travel_fee_tiers (
        id SERIAL PRIMARY KEY,
        min_km NUMERIC(6, 2) NOT NULL,
        fee_cents INTEGER NOT NULL DEFAULT 0
    );

CREATE UNIQUE INDEX IF NOT EXISTS "IDX_travel_fee_tiers_min_km" ON travel_fee_tiers (min_km);

INSERT INTO travel_fee_tiers (min_km, fee_cents) VALUES (0, 0), (10, 200);

-- Records this bootstrap as already-applied so `npm run migration:run`
-- One row per "journée calme" admin notification sent (see QuietDaysService).
CREATE TABLE
    IF NOT EXISTS quiet_day_notifications (
        date TEXT PRIMARY KEY,
        idea_keys TEXT NOT NULL,
        sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE TABLE
    IF NOT EXISTS page_views (
        id SERIAL PRIMARY KEY,
        path TEXT NOT NULL,
        visitor_id TEXT NOT NULL,
        source TEXT NOT NULL,
        device TEXT NOT NULL,
        campaign VARCHAR(30),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE INDEX IF NOT EXISTS "IDX_page_views_created_at" ON page_views (created_at);
CREATE INDEX IF NOT EXISTS "IDX_page_views_visitor_id_created_at" ON page_views (visitor_id, created_at);

CREATE TABLE
    IF NOT EXISTS client_messages (
        id SERIAL PRIMARY KEY,
        client_id INTEGER NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
        sender TEXT NOT NULL CHECK (sender IN ('client', 'admin')),
        body TEXT NOT NULL DEFAULT '',
        photo TEXT,
        reservation_id INTEGER REFERENCES reservations (id) ON DELETE SET NULL,
        read_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

CREATE INDEX IF NOT EXISTS "IDX_client_messages_client_created" ON client_messages (client_id, created_at);

CREATE TABLE
    IF NOT EXISTS payments (
        id SERIAL PRIMARY KEY,
        group_id TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        stripe_checkout_session_id TEXT,
        stripe_payment_intent_id TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        refunded_amount_cents INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        authorized_at TIMESTAMPTZ,
        paid_at TIMESTAMPTZ,
        refunded_at TIMESTAMPTZ
    );

CREATE INDEX IF NOT EXISTS "IDX_payments_group_id" ON payments (group_id);

-- doesn't try to re-run the (already-executed-via-this-file) InitSchema
-- migration against this database later.
CREATE TABLE
    IF NOT EXISTS migrations (
        id SERIAL PRIMARY KEY,
        timestamp BIGINT NOT NULL,
        name VARCHAR NOT NULL
    );

INSERT INTO
    migrations (timestamp, name)
VALUES
    (1784301498502, 'InitSchema1784301498502'),
    (1784321118308, 'AddGalleryBeforeAfter1784321118308'),
    (1784394804417, 'AddReservationReminderSent1784394804417'),
    (1784529892155, 'AddReservationLocation1784529892155'),
    (1784531313161, 'AddAppSettings1784531313161'),
    (1784887549892, 'AddServiceAddons1784887549892'),
    (1784973912847, 'AddTravelFee1784973912847'),
    (1784974821563, 'AddServiceCategories1784974821563'),
    (1784978234901, 'AddServiceCategoryParent1784978234901'),
    (1785012345678, 'AddAdminCalendarToken1785012345678'),
    (1785018765432, 'AddGalleryCategory1785018765432'),
    (1785100000000, 'AddTravelDistance1785100000000'),
    (1785200000000, 'AddTravelFeeTiers1785200000000'),
    (1785300000000, 'AddPushSubscriptions1785300000000'),
    (1785400000000, 'AddProducts1785400000000'),
    (1785500000000, 'AddInvoices1785500000000'),
    (1785600000000, 'AddProductPurchasePrice1785600000000'),
    (1785700000000, 'AddExpenses1785700000000'),
    (1785800000000, 'AddClients1785800000000'),
    (1785900000000, 'AddPromotions1785900000000'),
    (1786000000000, 'AddCancellationReason1786000000000'),
    (1786100000000, 'AddContactMessageIsRead1786100000000'),
    (1786200000000, 'AddReviewAdminReply1786200000000'),
    (1786300000000, 'ContactMessagePhoneInsteadOfEmail1786300000000'),
    (1786400000000, 'AddPageViews1786400000000'),
    (1786500000000, 'AddPayments1786500000000'),
    (1786600000000, 'AddAuthorizedAtAndOnSitePayment1786600000000'),
    (1786700000000, 'AddClientAccountsAndLoyalty1786700000000'),
    (1786800000000, 'AddPromotionOwnerAndUsage1786800000000'),
    (1786900000000, 'AddPointsLoyaltyAndReferral1786900000000'),
    (1787000000000, 'AddAccountLifecycle1787000000000'),
    (1787100000000, 'AddClientFirstAndLastName1787100000000'),
    (1787300000000, 'AddReservationRewardCode1787300000000'),
    (1787400000000, 'AddClientMessages1787400000000'),
    (1787500000000, 'AddTrafficCampaign1787500000000'),
    (1787600000000, 'AddPromotionSingleUse1787600000000'),
    (1787700000000, 'AddQuietDayNotifications1787700000000');

-- Admin account — username "carla", password "Carla0303!" (bcrypt, cost 12).
-- Change this password after first login in a real deployment.
INSERT INTO
    admins (username, password_hash)
VALUES
    (
        'carla',
        '$2a$12$F8rHURhmtmTIHnQbf3cOBOu9dM1c9qaa8f4gsyyrJfW.S7XHKVnQK'
    );

-- No demo services/gallery/reviews seeded — this is a real business, not a
-- local dev demo. Carla adds her own prestations, photos, and moderates
-- reviews from the admin panel after first login.
