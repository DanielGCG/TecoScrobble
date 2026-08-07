const { Sequelize, DataTypes, Op } = require('sequelize');
require('dotenv').config();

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

// Conexão separada para o banco do sistema Teco (Apenas Leitura / Validação)
const sequelizeTeco = new Sequelize(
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

// Tabela 'user' do sistema Teco (Somente para buscar nomes ativos e permissões)
const User = sequelizeTeco.define('User', {
    id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
    username: { type: DataTypes.STRING(16), allowNull: false },
    lastfmusername: { type: DataTypes.STRING(64) },
    roleId: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 20 }
}, {
    tableName: 'user',
    timestamps: false
});

// Tabela 'session' do sistema Teco (Para validar cookies)
const UserSession = sequelizeTeco.define('UserSession', {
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

// --- MODELS BOTECOSCROBBLE ---

const Artist = sequelize.define('Artist', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING, allowNull: false, unique: true },
    image_url: { type: DataTypes.STRING(500) }
}, {
    tableName: 'sb_artists',
    timestamps: false
});

const Track = sequelize.define('Track', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    artist: { type: DataTypes.STRING, allowNull: false },
    track: { type: DataTypes.STRING, allowNull: false },
    album: { type: DataTypes.STRING },
    genre: { type: DataTypes.STRING(50) },
    image_url: { type: DataTypes.STRING(500) },
    preview_url: { type: DataTypes.STRING(500) }
}, {
    tableName: 'sb_tracks',
    timestamps: false,
    indexes: [{ name: 'unique_artist_track', unique: true, fields: ['artist', 'track'] }]
});

const Scrobble = sequelize.define('Scrobble', {
    uts: { type: DataTypes.BIGINT, primaryKey: true },
    user: { type: DataTypes.STRING(64), primaryKey: true },
    trackId: { type: DataTypes.INTEGER, allowNull: false },
    date_str: { type: DataTypes.STRING(10) }
}, {
    tableName: 'sb_scrobbles',
    timestamps: false,
    indexes: [
        { name: 'idx_user_uts', fields: ['user', 'uts'] },
        { name: 'idx_date', fields: ['date_str'] },
        { name: 'idx_trackId', fields: ['trackId'] }
    ]
});

// Relacionamentos
Scrobble.belongsTo(Track, { foreignKey: 'trackId' });
Track.hasMany(Scrobble, { foreignKey: 'trackId' });

const getValidLastFmUsers = async () => {
    const users = await User.findAll({
        where: {
            lastfmusername: { [Op.and]: [{ [Op.not]: null }, { [Op.ne]: '' }] }
        },
        attributes: ['lastfmusername']
    });
    return [...new Set(users.map(u => u.lastfmusername.trim()))];
};

const cleanupOrphanedScrobbles = async (validUsers = null) => {
    try {
        if (!validUsers) validUsers = await getValidLastFmUsers();
        if (validUsers.length > 0) {
            const deleted = await Scrobble.destroy({ where: { user: { [Op.notIn]: validUsers } } });
            if (deleted > 0) console.log(`[DB] Limpos ${deleted} scrobbles órfãos.`);
        }
    } catch (e) {
        console.error('[DB] Erro ao limpar scrobbles órfãos:', e.message);
    }
};

const syncDb = async () => {
    try {
        await sequelize.authenticate();
        await sequelizeTeco.authenticate();
        console.log('[DB] Conectado aos bancos BotecoScrobble e Teco.');
        await sequelize.sync(); // Cria as tabelas se não existirem
        console.log('[DB] Tabelas sincronizadas.');
    } catch (error) {
        console.error('[DB] Erro ao conectar:', error);
    }
};

module.exports = { sequelize, sequelizeTeco, Scrobble, Track, Artist, User, UserSession, syncDb, getValidLastFmUsers, cleanupOrphanedScrobbles };
