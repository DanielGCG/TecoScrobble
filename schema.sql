CREATE DATABASE IF NOT EXISTS botecoscrobble CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE botecoscrobble;

-- As tabelas serão criadas automaticamente pelo Sequelize via db.sync()

CREATE TABLE IF NOT EXISTS sb_artists (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL UNIQUE,
    image_url VARCHAR(500)
);

CREATE TABLE IF NOT EXISTS sb_tracks (
    id INT AUTO_INCREMENT PRIMARY KEY,
    artist VARCHAR(255) NOT NULL,
    track VARCHAR(255) NOT NULL,
    album VARCHAR(255),
    genre VARCHAR(50),
    image_url VARCHAR(500),
    preview_url VARCHAR(500),
    UNIQUE INDEX unique_artist_track (artist, track)
);

CREATE TABLE IF NOT EXISTS sb_scrobbles (
    uts BIGINT NOT NULL,
    user VARCHAR(64) NOT NULL,
    trackId INT NOT NULL,
    date_str VARCHAR(10),
    PRIMARY KEY (uts, user),
    FOREIGN KEY (trackId) REFERENCES sb_tracks(id) ON DELETE CASCADE,
    INDEX idx_user_uts (user, uts),
    INDEX idx_date (date_str),
    INDEX idx_trackId (trackId)
);
