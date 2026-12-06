CREATE TABLE `custom_feeds` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`url_key` text NOT NULL,
	`channel` text DEFAULT 'it' NOT NULL,
	`lang` text DEFAULT 'ja' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `custom_feeds_url_key_unique` ON `custom_feeds` (`url_key`);
