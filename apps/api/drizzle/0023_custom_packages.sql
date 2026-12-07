CREATE TABLE "event_turned_away" (
	"event_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_turned_away_event_id_user_id_pk" PRIMARY KEY("event_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_guest_photo_limit_check";--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "custom_limits" jsonb;--> statement-breakpoint
ALTER TABLE "event_turned_away" ADD CONSTRAINT "event_turned_away_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_turned_away" ADD CONSTRAINT "event_turned_away_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_guest_photo_limit_check" CHECK ("events"."guest_photo_limit" IS NULL OR "events"."guest_photo_limit" IN (10, 24, 36, 50, 75, 100, 150, 200, 300, 20, 40, 60));