let scenarios = [];
let draggedId = null;

function save() {
    localStorage.setItem(
        "qa-board",
        JSON.stringify(scenarios)
    );
}

function escapeHTML(str) {
    if (!str) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function formatText(str) {
    return escapeHTML(str).replace(/\n/g, "<br>");
}

function getPriorityColor(priority) {
    switch ((priority || "").toLowerCase()) {
        case "alta":
            return "#ef4444";
        case "média":
        case "media":
            return "#f59e0b";
        case "baixa":
            return "#10b981";
        default:
            return "#2563eb";
    }
}

function extractStep(actionCol, expectedCol) {
    actionCol = (actionCol || "").trim();
    expectedCol = (expectedCol || "").trim();

    if (!actionCol && !expectedCol) return null;

    // Se apenas expectedCol foi preenchida
    if (!actionCol && expectedCol) {
        const regex = /(?:^|\n|\r|\|)\s*(?:resultado esperado|expected result)\s*:\s*/i;
        const match = expectedCol.match(regex);
        if (match) {
            const actionPart = expectedCol.substring(0, match.index).trim();
            const expectedPart = expectedCol.substring(match.index + match[0].length).trim();
            return { action: actionPart, expected: expectedPart };
        }
        if (expectedCol.includes("|")) {
            const parts = expectedCol.split("|").map(p => p.trim()).filter(Boolean);
            if (parts.length > 1) {
                return { action: parts[0], expected: parts.slice(1).join(" | ") };
            }
        }
        return { action: "", expected: expectedCol };
    }

    // Se apenas actionCol foi preenchida
    if (actionCol && !expectedCol) {
        const regex = /(?:^|\n|\r|\|)\s*(?:resultado esperado|expected result)\s*:\s*/i;
        const match = actionCol.match(regex);
        if (match) {
            const actionPart = actionCol.substring(0, match.index).trim();
            const expectedPart = actionCol.substring(match.index + match[0].length).trim();
            return { action: actionPart, expected: expectedPart };
        }
        return { action: actionCol, expected: "" };
    }

    // Ambas preenchidas
    return { action: actionCol, expected: expectedCol };
}

function splitNumberedSteps(value) {
    value = (value || "").trim();
    if (!value) return [];

    const marker = /(?:^|\n)(?=\s*(?:passo\s*)?\d+\s*[.):-]\s*)/gi;
    const starts = Array.from(value.matchAll(marker), match =>
        match.index + (match[0].startsWith("\n") ? 1 : 0)
    );

    if (starts.length <= 1) return [value];

    return starts.map((start, index) => {
        const end = index + 1 < starts.length ? starts[index + 1] : value.length;
        return value.slice(start, end).trim();
    });
}

function extractSteps(actionCol, expectedCol) {
    const action = (actionCol || "").trim();
    const expected = (expectedCol || "").trim();

    if (!action && !expected) return [];

    const actionSteps = splitNumberedSteps(action);
    const expectedSteps = splitNumberedSteps(expected);
    const stepCount = Math.max(actionSteps.length, expectedSteps.length);

    if (stepCount <= 1) {
        const step = extractStep(action, expected);
        return step ? [step] : [];
    }

    return Array.from({ length: stepCount }, (_, index) => ({
        action: actionSteps[index] || (index === 0 && actionSteps[0] ? actionSteps[0] : ""),
        expected: expectedSteps[index] || (index === 0 && expectedSteps[0] ? expectedSteps[0] : "")
    })).filter(step => step.action || step.expected);
}

function decodeImportedFile(buffer) {
    const bytes = new Uint8Array(buffer);

    if (bytes[0] === 0xFF && bytes[1] === 0xFE) {
        return new TextDecoder("utf-16le").decode(buffer);
    }

    if (bytes[0] === 0xFE && bytes[1] === 0xFF) {
        return new TextDecoder("utf-16be").decode(buffer);
    }

    if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
        return new TextDecoder("utf-8").decode(buffer);
    }

    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch (error) {
        return new TextDecoder("windows-1252").decode(buffer);
    }
}

function parseCSV(csv) {
    if (!csv) return [];

    // Remove BOM se existir
    if (csv.charCodeAt(0) === 0xFEFF) {
        csv = csv.slice(1);
    }

    const rows = [];
    let row = [];
    let field = "";
    let quoted = false;

    for (let i = 0; i < csv.length; i++) {
        const c = csv[i];
        const next = csv[i + 1];

        if (c === '"' && quoted) {
            if (next === '"') {
                field += '"';
                i++;
            } else {
                quoted = false;
            }
            continue;
        }

        if (c === '"' && field.length === 0) {
            quoted = true;
            continue;
        }

        if (c === ";" && !quoted) {
            row.push(field);
            field = "";
            continue;
        }

        if ((c === "\n" || c === "\r") && !quoted) {
            if (c === "\r" && next === "\n") {
                i++;
            }
            row.push(field);
            if (row.length && row.some(cell => cell.trim() !== "")) {
                rows.push(row);
            }
            row = [];
            field = "";
            continue;
        }

        field += c;
    }

    if (field || row.length) {
        row.push(field);
        if (row.some(cell => cell.trim() !== "")) {
            rows.push(row);
        }
    }

    if (rows.length === 0) return [];

    // Mapeamento dinâmico de colunas com fallback para as posições padrão do cabeçalho
    // Name;Status;Precondition;Objective;Priority;Test Script;Test Script (Step-by-Step) - Expected Result
    let nameIdx = 0;
    let statusIdx = 1;
    let preIdx = 2;
    let objIdx = 3;
    let priorityIdx = 4;
    let scriptIdx = 5;
    let expectedIdx = 6;

    const headerRow = rows[0];
    const isHeader = headerRow.some(cell => {
        const val = (cell || "").trim().toLowerCase();
        return val === "name" || val === "nome" || val === "test script" || val === "precondition";
    });

    if (isHeader) {
        headerRow.forEach((col, idx) => {
            const h = (col || "").trim().toLowerCase();
            if (h === "name" || h === "nome") nameIdx = idx;
            else if (h === "status") statusIdx = idx;
            else if (h.includes("precondition") || h.includes("pré-condição") || h.includes("pre-condição")) preIdx = idx;
            else if (h.includes("objective") || h.includes("objetivo")) objIdx = idx;
            else if (h === "priority" || h === "prioridade") priorityIdx = idx;
            else if (h === "test script" || h === "script") scriptIdx = idx;
            else if (h.includes("expected result") || h.includes("resultado esperado")) expectedIdx = idx;
        });
    }

    const startIndex = isHeader ? 1 : 0;
    const result = [];
    let current = null;

    for (let i = startIndex; i < rows.length; i++) {
        const c = rows[i];
        const name = (c[nameIdx] || "").trim();

        if (name) {
            current = {
                id: (typeof crypto !== "undefined" && crypto.randomUUID)
                    ? crypto.randomUUID()
                    : 'id_' + Math.random().toString(36).substring(2, 9),
                board: "todo",
                name: name,
                status: (c[statusIdx] || "").trim(),
                pre: (c[preIdx] || "").trim(),
                objective: (c[objIdx] || "").trim(),
                priority: (c[priorityIdx] || "").trim(),
                steps: []
            };

            current.steps.push(...extractSteps(c[scriptIdx], c[expectedIdx]));

            result.push(current);
        } else if (current) {
            current.steps.push(...extractSteps(c[scriptIdx], c[expectedIdx]));
        }
    }

    return result;
}

function render() {
    const search = document.getElementById("search").value.toLowerCase();
    const priority = document.getElementById("priorityFilter").value;

    ["todo", "review", "done"].forEach(col => {
        document.getElementById(col).innerHTML = "";
    });

    scenarios
        .filter(item => {
            const matchText = (item.name || "").toLowerCase().includes(search);
            const matchPriority = !priority || item.priority === priority;
            return matchText && matchPriority;
        })
        .forEach(item => {
            const card = document.createElement("div");
            card.className = "card";
            card.draggable = true;
            card.style.borderLeft = "6px solid " + getPriorityColor(item.priority);

            card.innerHTML = `
                <b>${escapeHTML(item.name)}</b>
                <br><br>
                <span class="badge" style="background:${getPriorityColor(item.priority)}">
                    ${escapeHTML(item.priority || "Sem prioridade")}
                </span>
                <br>
                <small>
                    ${escapeHTML(item.status)} | ${item.steps.length} passos
                </small>
                <br><br>
                <button class="btn" onclick="openScenario('${item.id}')">Abrir</button>
                <button class="btn btn-edit" onclick="editScenario('${item.id}')">Editar</button>
                <button class="btn btn-delete" style="background:#dc2626;" onclick="deleteScenario('${item.id}')">Excluir</button>
            `;

            card.ondragstart = () => {
                draggedId = item.id;
            };

            document.getElementById(item.board).appendChild(card);
        });

    document.getElementById("todoCount").innerText = scenarios.filter(x => x.board === "todo").length;
    document.getElementById("reviewCount").innerText = scenarios.filter(x => x.board === "review").length;
    document.getElementById("doneCount").innerText = scenarios.filter(x => x.board === "done").length;

    document.querySelectorAll(".cards").forEach(col => {
        col.ondragover = e => {
            e.preventDefault();
        };

        col.ondrop = () => {
            const scenario = scenarios.find(s => s.id === draggedId);
            if (!scenario) return;
            scenario.board = col.id;
            save();
            render();
        };
    });
}

function openScenario(id) {
    const s = scenarios.find(x => x.id === id);
    if (!s) return;

    document.getElementById("title").innerText = s.name;

    let html = `
        <p><b>Status:</b> ${escapeHTML(s.status || "-")}</p>
        <p><b>Prioridade:</b> ${escapeHTML(s.priority || "-")}</p>
        <p><b>Objetivo:</b> ${formatText(s.objective || "-")}</p>
        <p><b>Pré-condição:</b> ${formatText(s.pre || "-")}</p>
    `;

    s.steps.forEach((step, index) => {
        html += `
            <hr>
            <h4>Passo ${index + 1}</h4>
            <p>
                <b>Ação:</b><br>
                ${formatText(step.action || "-")}
            </p>
            <p>
                <b>Resultado Esperado:</b><br>
                ${formatText(step.expected || "-")}
            </p>
        `;
    });

    document.getElementById("details").innerHTML = html;
    document.getElementById("modal").style.display = "flex";
}

function closeModal() {
    document.getElementById("modal").style.display = "none";
}

function deleteScenario(id) {
    const scenario = scenarios.find(x => x.id === id);
    if (!scenario) return;

    if (!confirm(`Deseja excluir o cenário:\n\n${scenario.name}?`)) {
        return;
    }

    scenarios = scenarios.filter(x => x.id !== id);
    save();
    render();
}

function editScenario(id) {
    const s = scenarios.find(x => x.id === id);
    if (!s) return;

    document.getElementById("editId").value = s.id;
    document.getElementById("editName").value = s.name;
    document.getElementById("editStatus").value = s.status || "";
    document.getElementById("editObjective").value = s.objective || "";
    document.getElementById("editPre").value = s.pre || "";

    const prioritySelect = document.getElementById("editPriority");
    const importedPriority = prioritySelect.querySelector("option[data-imported]");
    if (importedPriority) importedPriority.remove();

    const priority = s.priority || "";
    if (!Array.from(prioritySelect.options).some(option => option.value === priority)) {
        const option = document.createElement("option");
        option.value = priority;
        option.textContent = priority;
        option.dataset.imported = "true";
        prioritySelect.appendChild(option);
    }
    prioritySelect.value = priority;

    const steps = s.steps.length ? s.steps : [{ action: "", expected: "" }];
    document.getElementById("editSteps").innerHTML = steps.map(
        (step, index) => `
            <hr>
            <h4>Passo ${index + 1}</h4>
            <label for="editAction${index}">Ação</label>
            <textarea id="editAction${index}"></textarea>
            <label for="editExpected${index}">Resultado Esperado</label>
            <textarea id="editExpected${index}"></textarea>
        `
    ).join("");

    steps.forEach((step, index) => {
        document.getElementById(`editAction${index}`).value = step.action || "";
        document.getElementById(`editExpected${index}`).value = step.expected || "";
    });

    document.getElementById("editModal").style.display = "flex";
}

function closeEditModal() {
    document.getElementById("editModal").style.display = "none";
}

function saveEdit() {
    const id = document.getElementById("editId").value;
    const s = scenarios.find(x => x.id === id);
    if (!s) return;

    s.name = document.getElementById("editName").value;
    s.status = document.getElementById("editStatus").value;
    s.objective = document.getElementById("editObjective").value;
    s.pre = document.getElementById("editPre").value;
    s.priority = document.getElementById("editPriority").value;

    const steps = s.steps.length ? s.steps : [{ action: "", expected: "" }];
    steps.forEach((step, index) => {
        step.action = document.getElementById(`editAction${index}`).value;
        step.expected = document.getElementById(`editExpected${index}`).value;
    });
    if (!s.steps.length && (steps[0].action || steps[0].expected)) {
        s.steps = steps;
    }

    save();
    closeEditModal();
    render();
}

function clearBoard() {
    if (!confirm("Deseja realmente remover todos os cenários?")) {
        return;
    }
    scenarios = [];
    localStorage.removeItem("qa-board");
    render();
}

function exportJson() {
    const blob = new Blob(
        [JSON.stringify(scenarios, null, 2)],
        { type: "application/json" }
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "qa-review-board.json";
    a.click();
}

function escapeCSV(value) {
    value = value || "";
    value = String(value);
    if (value.includes(";") || value.includes('"') || value.includes("\n") || value.includes("\r")) {
        return '"' + value.replace(/"/g, '""') + '"';
    }
    return value;
}

function exportCSV() {
    const lines = [];
    lines.push(
        "Name;Status;Precondition;Objective;Priority;Test Script;Test Script (Step-by-Step) - Expected Result"
    );

    scenarios.forEach(scenario => {
        if (!scenario.steps || scenario.steps.length === 0) {
            lines.push([
                escapeCSV(scenario.name),
                escapeCSV(scenario.status),
                escapeCSV(scenario.pre),
                escapeCSV(scenario.objective),
                escapeCSV(scenario.priority),
                "",
                ""
            ].join(";"));
            return;
        }

        scenario.steps.forEach((step, index) => {
            lines.push([
                index === 0 ? escapeCSV(scenario.name) : "",
                index === 0 ? escapeCSV(scenario.status) : "",
                index === 0 ? escapeCSV(scenario.pre) : "",
                index === 0 ? escapeCSV(scenario.objective) : "",
                index === 0 ? escapeCSV(scenario.priority) : "",
                escapeCSV(step.action),
                escapeCSV(step.expected)
            ].join(";"));
        });
    });

    const blob = new Blob(
        ["\uFEFF", lines.join("\r\n")],
        { type: "text/csv;charset=utf-8;" }
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "qa-review-board.csv";
    a.click();
}

function exportAll() {
    exportJson();
    setTimeout(() => exportCSV(), 300);
}

document.getElementById("file").addEventListener("change", e => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = result => {
        const content = decodeImportedFile(result.target.result);
        let novos = [];

        if (file.name.endsWith(".json")) {
            try {
                novos = JSON.parse(content);
            } catch (err) {
                console.error("Erro ao ler JSON:", err);
                alert("Erro ao ler arquivo JSON.");
                return;
            }
        } else {
            novos = parseCSV(content);
        }

        const existentes = new Set(
            scenarios.map(s => (s.name || "").trim().toLowerCase())
        );

        let adicionados = 0;
        novos.forEach(novo => {
            const chave = (novo.name || "").trim().toLowerCase();
            if (chave && !existentes.has(chave)) {
                scenarios.push(novo);
                existentes.add(chave);
                adicionados++;
            }
        });

        save();
        render();
        e.target.value = "";
    };

    reader.readAsArrayBuffer(file);
});

document.getElementById("search").addEventListener("input", render);
document.getElementById("priorityFilter").addEventListener("change", render);

const saved = localStorage.getItem("qa-board");
if (saved) {
    try {
        scenarios = JSON.parse(saved);
    } catch (error) {
        console.error(error);
        scenarios = [];
    }
}

render();
