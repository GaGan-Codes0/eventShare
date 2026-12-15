CREATE TABLE "event_join_requests" (
	"event_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"declined_at" timestamp with time zone,
	CONSTRAINT "event_join_requests_event_id_user_id_pk" PRIMARY KEY("event_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "invite_token" text;--> statement-breakpoint
UPDATE "events" SET "invite_token" = replace(gen_random_uuid()::text, '-', '') WHERE "invite_token" IS NULL;--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "invite_token" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "approve_guests" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "event_join_requests" ADD CONSTRAINT "event_join_requests_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_join_requests" ADD CONSTRAINT "event_join_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_invite_token_unique" UNIQUE("invite_token");