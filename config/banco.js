const { Sequelize, DataTypes, Op } = require('sequelize');
const { criarCacheTtl } = require('../servicos/cache');
require('dotenv').config();

const cacheUsuariosAtivos = criarCacheTtl(60 * 1000, 1);

const sequelize = new Sequelize(
    process.env.DB_NAME,
    process.env.DB_USER,
    process.env.DB_PASS,
    {
        host: process.env.DB_HOST,
        dialect: 'mysql',
        logging: false,
        define: {
            charset: 'utf8mb4',
            collate: 'utf8mb4_unicode_ci'
        }
    }
);

const sequelizeBoteco = new Sequelize(
    process.env.DB_NAME_TECO,
    process.env.DB_USER_TECO,
    process.env.DB_PASS_TECO,
    {
        host: process.env.DB_HOST_TECO,
        port: process.env.DB_PORT_TECO,
        dialect: 'mysql',
        logging: false
    }
);

// Operações principais

async function conectarBancos() {
    try {
        await sequelize.authenticate();
        await sequelizeBoteco.authenticate();
        await garantirMigracaoSchema();
        console.log('[DB] Conectado aos bancos BotecoScrobble e Boteco.');
    } catch (erro) {
        console.error('[DB] Erro ao conectar:', erro);
    }
}

async function garantirMigracaoSchema() {
    const colunas = [
        { tabela: 'sb_artists', coluna: 'country_synced_at', definicao: 'DATETIME NULL AFTER `metadata_synced_at`' },
        { tabela: 'sb_albums', coluna: 'release_year', definicao: 'SMALLINT NULL AFTER `caa_release_mbid`', posMigracao: 'UPDATE sb_albums SET cover_synced_at = NULL WHERE release_year IS NULL' },
        { tabela: 'sb_albums', coluna: 'genre', definicao: 'VARCHAR(64) NULL AFTER `release_year`' },
        { tabela: 'sb_tracks', coluna: 'release_year', definicao: 'SMALLINT NULL AFTER `duration_ms`', posMigracao: 'UPDATE sb_tracks SET metadata_synced_at = NULL WHERE recording_mbid IS NOT NULL AND release_year IS NULL' }
    ];

    const [existentes] = await sequelize.query(`
        SELECT TABLE_NAME AS tabela, COLUMN_NAME AS coluna
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME IN ('sb_artists', 'sb_albums', 'sb_tracks')
    `);
    const conjunto = new Set(existentes.map(r => `${r.tabela}.${r.coluna}`));

    for (const item of colunas) {
        if (conjunto.has(`${item.tabela}.${item.coluna}`)) continue;
        await sequelize.query(`ALTER TABLE \`${item.tabela}\` ADD COLUMN \`${item.coluna}\` ${item.definicao}`);
        if (item.posMigracao) await sequelize.query(item.posMigracao);
        console.log(`[DB] Migração aplicada: ${item.tabela}.${item.coluna}`);
    }
}

async function listarUsuariosListenBrainz(opcoes = {}) {
    if (!opcoes.forcarAtualizacao) {
        const emCache = cacheUsuariosAtivos.obter('usuarios');
        if (emCache) return emCache;
    }

    const usuarios = await User.findAll({
        where: {
            listenbrainzusername: { [Op.and]: [{ [Op.not]: null }, { [Op.ne]: '' }] }
        },
        attributes: ['listenbrainzusername'],
        order: [['listenbrainzusername', 'ASC']],
        raw: true
    });

    const lista = Array.from(new Set(usuarios.map(u => u.listenbrainzusername.trim()).filter(Boolean)));
    cacheUsuariosAtivos.definir('usuarios', lista);
    return lista;
}

async function limparScrobblesOrfaos(usuariosValidos = null) {
    try {
        const listaValida = usuariosValidos || await listarUsuariosListenBrainz();
        if (listaValida.length === 0) return;

        const removidos = await Scrobble.destroy({ where: { user: { [Op.notIn]: listaValida } } });
        await SyncState.destroy({ where: { user: { [Op.notIn]: listaValida } } });
        if (removidos > 0) console.log(`[DB] Limpos ${removidos} scrobbles órfãos.`);
    } catch (erro) {
        console.error('[DB] Erro ao limpar scrobbles órfãos:', erro.message);
    }
}

// Models do Boteco (leitura e sessão)

const User = sequelizeBoteco.define('User', {
    id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
    username: { type: DataTypes.STRING(16), allowNull: false },
    listenbrainzusername: { type: DataTypes.STRING(64) },
    roleId: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 20 }
}, {
    tableName: 'user',
    timestamps: false
});

const UserSession = sequelizeBoteco.define('UserSession', {
    id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
    userId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: User, key: 'id' } },
    cookie: { type: DataTypes.STRING(255), allowNull: false },
    expiresat: { type: DataTypes.DATE, allowNull: false }
}, {
    tableName: 'session',
    timestamps: false
});

User.hasMany(UserSession, { foreignKey: 'userId' });
UserSession.belongsTo(User, { foreignKey: 'userId' });

// Models do BotecoScrobble

const Artist = sequelize.define('Artist', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(255), allowNull: false },
    mbid: { type: DataTypes.CHAR(36), allowNull: true },
    area: { type: DataTypes.STRING(128), allowNull: true },
    type: { type: DataTypes.STRING(32), allowNull: true },
    begin_year: { type: DataTypes.SMALLINT, allowNull: true },
    genre: { type: DataTypes.STRING(64), allowNull: true },
    tags: { type: DataTypes.TEXT, allowNull: true },
    image_url: { type: DataTypes.STRING(512), allowNull: true },
    metadata_synced_at: { type: DataTypes.DATE, allowNull: true },
    country_synced_at: { type: DataTypes.DATE, allowNull: true },
    image_synced_at: { type: DataTypes.DATE, allowNull: true }
}, {
    tableName: 'sb_artists',
    timestamps: false
});

const Album = sequelize.define('Album', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    artistId: { type: DataTypes.INTEGER, allowNull: false },
    title: { type: DataTypes.STRING(255), allowNull: false },
    release_mbid: { type: DataTypes.CHAR(36), allowNull: true },
    release_group_mbid: { type: DataTypes.CHAR(36), allowNull: true },
    caa_id: { type: DataTypes.BIGINT, allowNull: true },
    caa_release_mbid: { type: DataTypes.CHAR(36), allowNull: true },
    release_year: { type: DataTypes.SMALLINT, allowNull: true },
    genre: { type: DataTypes.STRING(64), allowNull: true },
    cover_url: { type: DataTypes.STRING(512), allowNull: true },
    cover_synced_at: { type: DataTypes.DATE, allowNull: true }
}, {
    tableName: 'sb_albums',
    timestamps: false
});

const Track = sequelize.define('Track', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    artistId: { type: DataTypes.INTEGER, allowNull: false },
    albumId: { type: DataTypes.INTEGER, allowNull: true },
    artist: { type: DataTypes.STRING(255), allowNull: false },
    track: { type: DataTypes.STRING(255), allowNull: false },
    album: { type: DataTypes.STRING(255), allowNull: true },
    recording_mbid: { type: DataTypes.CHAR(36), allowNull: true },
    recording_msid: { type: DataTypes.CHAR(36), allowNull: true },
    duration_ms: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    release_year: { type: DataTypes.SMALLINT, allowNull: true },
    genre: { type: DataTypes.STRING(64), allowNull: true },
    image_url: { type: DataTypes.STRING(512), allowNull: true },
    metadata_synced_at: { type: DataTypes.DATE, allowNull: true },
    media_synced_at: { type: DataTypes.DATE, allowNull: true }
}, {
    tableName: 'sb_tracks',
    timestamps: false
});

const Scrobble = sequelize.define('Scrobble', {
    uts: { type: DataTypes.BIGINT, primaryKey: true },
    user: { type: DataTypes.STRING(64), primaryKey: true },
    trackId: { type: DataTypes.INTEGER, allowNull: false },
    date_str: { type: DataTypes.CHAR(10), allowNull: false }
}, {
    tableName: 'sb_scrobbles',
    timestamps: false
});

const SyncState = sequelize.define('SyncState', {
    user: { type: DataTypes.STRING(64), primaryKey: true },
    is_valid: { type: DataTypes.BOOLEAN, allowNull: true, defaultValue: null },
    remote_listen_count: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    account_oldest_uts: { type: DataTypes.BIGINT, allowNull: true },
    validated_at: { type: DataTypes.DATE, allowNull: true },
    newest_uts: { type: DataTypes.BIGINT, allowNull: true },
    oldest_uts: { type: DataTypes.BIGINT, allowNull: true },
    historical_done: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    last_synced_at: { type: DataTypes.DATE, allowNull: true },
    last_error: { type: DataTypes.STRING(255), allowNull: true }
}, {
    tableName: 'sb_sync_state',
    timestamps: false
});

// Relacionamentos

Artist.hasMany(Album, { foreignKey: 'artistId' });
Album.belongsTo(Artist, { foreignKey: 'artistId' });

Artist.hasMany(Track, { foreignKey: 'artistId' });
Track.belongsTo(Artist, { foreignKey: 'artistId' });

Album.hasMany(Track, { foreignKey: 'albumId' });
Track.belongsTo(Album, { foreignKey: 'albumId' });

Scrobble.belongsTo(Track, { foreignKey: 'trackId' });
Track.hasMany(Scrobble, { foreignKey: 'trackId' });

module.exports = {
    sequelize,
    sequelizeBoteco,
    Scrobble,
    SyncState,
    Track,
    Album,
    Artist,
    User,
    UserSession,
    conectarBancos,
    listarUsuariosListenBrainz,
    limparScrobblesOrfaos
};
