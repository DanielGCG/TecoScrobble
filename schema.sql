-- ==========================================================
-- BotecoScrobble (ListenBrainz) - Schema MariaDB
-- ==========================================================
CREATE DATABASE IF NOT EXISTS `botecoscrobble`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `botecoscrobble`;

-- Se estiver recriando do zero a partir do schema antigo do Last.fm,
-- descomente as linhas abaixo (ATENÇÃO: apaga os scrobbles antigos):
-- SET FOREIGN_KEY_CHECKS = 0;
-- DROP TABLE IF EXISTS `sb_scrobbles`, `sb_tracks`, `sb_albums`, `sb_artists`, `sb_sync_state`;
-- SET FOREIGN_KEY_CHECKS = 1;

-- 1. Artistas (metadados do MusicBrainz + foto cacheada via Deezer)
CREATE TABLE IF NOT EXISTS `sb_artists` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `mbid` CHAR(36) NULL,
  `area` VARCHAR(128) NULL,
  `type` VARCHAR(32) NULL,
  `begin_year` SMALLINT NULL,
  `genre` VARCHAR(64) NULL,
  `tags` TEXT NULL,
  `image_url` VARCHAR(512) NULL,
  `metadata_synced_at` DATETIME NULL,
  `country_synced_at` DATETIME NULL,
  `image_synced_at` DATETIME NULL,
  UNIQUE KEY `uq_sb_artists_name` (`name`(191)),
  INDEX `idx_sb_artists_mbid` (`mbid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Álbuns / Releases (Cover Art Archive + fallback Deezer)
CREATE TABLE IF NOT EXISTS `sb_albums` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `artistId` INT NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `release_mbid` CHAR(36) NULL,
  `release_group_mbid` CHAR(36) NULL,
  `caa_id` BIGINT NULL,
  `caa_release_mbid` CHAR(36) NULL,
  `release_year` SMALLINT NULL,
  `genre` VARCHAR(64) NULL,
  `cover_url` VARCHAR(512) NULL,
  `cover_synced_at` DATETIME NULL,
  UNIQUE KEY `uq_sb_albums_artist_title` (`artistId`, `title`(191)),
  INDEX `idx_sb_albums_release_mbid` (`release_mbid`),
  CONSTRAINT `fk_sb_albums_artist` FOREIGN KEY (`artistId`) REFERENCES `sb_artists` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Faixas (Recordings)
CREATE TABLE IF NOT EXISTS `sb_tracks` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `artistId` INT NOT NULL,
  `albumId` INT NULL,
  `artist` VARCHAR(255) NOT NULL,
  `track` VARCHAR(255) NOT NULL,
  `album` VARCHAR(255) NULL,
  `recording_mbid` CHAR(36) NULL,
  `recording_msid` CHAR(36) NULL,
  `duration_ms` INT UNSIGNED NULL,
  `release_year` SMALLINT NULL,
  `genre` VARCHAR(64) NULL,
  `image_url` VARCHAR(512) NULL,
  `metadata_synced_at` DATETIME NULL,
  `media_synced_at` DATETIME NULL,
  UNIQUE KEY `unique_artist_track` (`artist`(100), `track`(100)),
  INDEX `idx_sb_tracks_artistId` (`artistId`),
  INDEX `idx_sb_tracks_albumId` (`albumId`),
  INDEX `idx_sb_tracks_recording_mbid` (`recording_mbid`),
  CONSTRAINT `fk_sb_tracks_artist` FOREIGN KEY (`artistId`) REFERENCES `sb_artists` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_sb_tracks_album` FOREIGN KEY (`albumId`) REFERENCES `sb_albums` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Scrobbles / Listens
CREATE TABLE IF NOT EXISTS `sb_scrobbles` (
  `uts` BIGINT NOT NULL,
  `user` VARCHAR(64) NOT NULL,
  `trackId` INT NOT NULL,
  `date_str` CHAR(10) NOT NULL,
  PRIMARY KEY (`uts`, `user`),
  INDEX `idx_user_uts` (`user`, `uts`),
  INDEX `idx_date` (`date_str`),
  INDEX `idx_trackId` (`trackId`),
  CONSTRAINT `fk_sb_scrobbles_track` FOREIGN KEY (`trackId`) REFERENCES `sb_tracks` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Checkpoint do SyncWorker (descoberta, validação e retomada exata de onde parou)
CREATE TABLE IF NOT EXISTS `sb_sync_state` (
  `user` VARCHAR(64) PRIMARY KEY,
  `is_valid` TINYINT(1) NULL DEFAULT NULL,
  `remote_listen_count` INT UNSIGNED NULL,
  `account_oldest_uts` BIGINT NULL,
  `validated_at` DATETIME NULL,
  `newest_uts` BIGINT NULL,
  `oldest_uts` BIGINT NULL,
  `historical_done` TINYINT(1) NOT NULL DEFAULT 0,
  `last_synced_at` DATETIME NULL,
  `last_error` VARCHAR(255) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
