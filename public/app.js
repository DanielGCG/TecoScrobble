let genresChartInstance = null;

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('btnRefresh').addEventListener('click', fetchData);
    fetchData(); // Initial load
});

async function fetchData() {
    const period = document.getElementById('periodFilter').value;
    const user = document.getElementById('userFilter').value;
    
    document.getElementById('loadingIndicator').style.display = 'block';
    document.getElementById('errorMsg').style.display = 'none';
    document.getElementById('contentArea').style.opacity = '0.5';

    try {
        const response = await fetch(`/api/data?period=${period}&user=${user}`);
        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                throw new Error("AUTH_ERROR");
            }
            throw new Error("API_ERROR");
        }

        const data = await response.json();
        
        // Popular filtro de usuários se ainda não estiver preenchido
        populateUserFilter(data.activeUsers);
        
        renderDashboard(data);
    } catch (e) {
        console.error(e);
        if (e.message === "AUTH_ERROR") {
            document.getElementById('errorMsg').style.display = 'block';
            document.getElementById('contentArea').style.display = 'none';
        } else {
            alert('Erro ao carregar os dados. Verifique a conexão com a API.');
        }
    } finally {
        document.getElementById('loadingIndicator').style.display = 'none';
        document.getElementById('contentArea').style.opacity = '1';
    }
}

function populateUserFilter(activeUsers) {
    if (!activeUsers) return;
    
    const select = document.getElementById('userFilter');
    // Se o select só tem a opção "group", adicionamos os usuários
    if (select.options.length === 1) {
        activeUsers.forEach(user => {
            const option = document.createElement('option');
            option.value = user;
            option.textContent = user;
            select.appendChild(option);
        });
    }
}

function renderDashboard(data) {
    document.getElementById('contentArea').style.display = 'grid'; // Restore if hidden
    renderGenresChart(data.topTags);
    renderTopArtists(data.topArtists);
    renderTopTracks(data.topTracks);
}

function renderGenresChart(topTags) {
    const ctx = document.getElementById('genresChart').getContext('2d');
    
    // Sort and limit to top 10
    const sortedTags = topTags.slice(0, 10);
    const labels = sortedTags.map(t => t[0]);
    const values = sortedTags.map(t => t[1]);

    if (genresChartInstance) {
        genresChartInstance.destroy();
    }

    genresChartInstance = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [{
                label: 'Scrobbles',
                data: values,
                backgroundColor: '#000080',
                borderColor: '#000040',
                borderWidth: 1
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: {
                    beginAtZero: true,
                    grid: {
                        color: '#c0c0c0'
                    }
                },
                x: {
                    grid: {
                        display: false
                    }
                }
            },
            plugins: {
                legend: {
                    display: false
                }
            }
        }
    });
}

function renderTopArtists(topArtists) {
    const container = document.getElementById('topArtistsList');
    if (!topArtists || topArtists.length === 0) {
        container.innerHTML = '<div class="empty-state">Nenhum artista encontrado no período.</div>';
        return;
    }

    let html = '';
    // Limit to 20 for UI brevity
    topArtists.slice(0, 20).forEach((a, index) => {
        html += `
            <div class="list-item">
                <div class="item-rank">${index + 1}</div>
                <img class="item-img" src="${a.image}">
                <div class="item-info">
                    <div class="item-title" title="${a.artist}">${a.artist}</div>
                </div>
                <div class="item-count">${a.playcount} plays</div>
            </div>
        `;
    });

    container.innerHTML = html;
}

function renderTopTracks(topTracks) {
    const container = document.getElementById('topTracksList');
    if (!topTracks || topTracks.length === 0) {
        container.innerHTML = '<div class="empty-state">Nenhuma música encontrada no período.</div>';
        return;
    }

    let html = '';
    topTracks.slice(0, 30).forEach((t, index) => {
        html += `
            <div class="list-item">
                <div class="item-rank">${index + 1}</div>
                <img class="item-img" src="${t.image}">
                <div class="item-info">
                    <div class="item-title" title="${t.track}">${t.track}</div>
                    <div class="item-subtitle" title="${t.artist}">${t.artist}</div>
                </div>
                <div class="item-count">${t.playcount} plays</div>
            </div>
        `;
    });

    container.innerHTML = html;
}
