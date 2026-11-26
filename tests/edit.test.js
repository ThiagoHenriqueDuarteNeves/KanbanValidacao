const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const script = fs.readFileSync(path.join(root, "app.js"), "utf8");

function createApp(scenarios) {
    const elements = new Map();
    let stepIds = [];
    let stored = JSON.stringify(scenarios);

    class Element {
        constructor(tag, id = "") {
            this.tag = tag;
            this.id = id;
            this.value = "";
            this.style = {};
            this.dataset = {};
            this.children = [];
            this.options = [];
        }

        set innerHTML(markup) {
            this.markup = markup;
            if (this.id !== "editSteps") return;

            stepIds.forEach(id => elements.delete(id));
            stepIds = [];
            for (const match of markup.matchAll(/<textarea\s+id="([^"]+)"/g)) {
                elements.set(match[1], new Element("textarea", match[1]));
                stepIds.push(match[1]);
            }
        }

        addEventListener() {}

        appendChild(child) {
            child.parent = this;
            this.children.push(child);
            if (this.tag === "select") this.options.push(child);
        }

        remove() {
            this.parent.children = this.parent.children.filter(child => child !== this);
            this.parent.options = this.parent.options.filter(child => child !== this);
        }

        querySelector(selector) {
            if (selector === "option[data-imported]") {
                return this.options.find(option => option.dataset.imported) || null;
            }
            return null;
        }
    }

    for (const match of html.matchAll(/<([a-z][a-z0-9]*)\b[^>]*\bid="([^"]+)"/gi)) {
        elements.set(match[2], new Element(match[1].toLowerCase(), match[2]));
    }

    const priority = elements.get("editPriority");
    const priorityMarkup = html.match(/<select\s+id="editPriority">([\s\S]*?)<\/select>/)[1];
    for (const match of priorityMarkup.matchAll(/<option(?:\s+value="([^"]*)")?\s*>([\s\S]*?)<\/option>/g)) {
        const option = new Element("option");
        option.value = match[1] === undefined ? match[2].trim() : match[1];
        priority.appendChild(option);
    }

    const document = {
        getElementById: id => elements.get(id) || null,
        createElement: tag => new Element(tag),
        querySelectorAll: () => []
    };
    const localStorage = {
        getItem: key => key === "qa-board" ? stored : null,
        setItem: (key, value) => {
            if (key === "qa-board") stored = value;
        },
        removeItem: key => {
            if (key === "qa-board") stored = null;
        }
    };
    const context = vm.createContext({ document, localStorage, console });
    vm.runInContext(script, context);

    return {
        context,
        element: id => elements.get(id),
        saved: () => JSON.parse(stored)
    };
}

test("editing saves status and every step without losing imported data", () => {
    const app = createApp([{
        id: "one",
        board: "review",
        name: "Original",
        status: "Aberto",
        pre: "Precondition",
        objective: "Objective",
        priority: "Crítica",
        steps: [
            { action: "\nFirst </textarea>", expected: "Expected", extra: "keep" },
            { action: "Second", expected: "Second expected" }
        ]
    }]);

    app.context.editScenario("one");
    assert.equal(app.element("editStatus").value, "Aberto");
    assert.equal(app.element("editPriority").value, "Crítica");
    assert.ok(app.element("editPriority").options.some(option => option.value === "Crítica"));
    assert.equal(app.element("editAction0").value, "\nFirst </textarea>");

    app.element("editName").value = "Updated";
    app.element("editStatus").value = "Validated";
    app.element("editPre").value = "Updated precondition";
    app.element("editObjective").value = "Updated objective";
    app.element("editAction0").value = "Updated action";
    app.element("editExpected0").value = "Updated result";
    app.element("editAction1").value = "Second action";
    app.element("editExpected1").value = "Second result";
    app.context.saveEdit();

    assert.deepEqual(app.saved()[0], {
        id: "one",
        board: "review",
        name: "Updated",
        status: "Validated",
        pre: "Updated precondition",
        objective: "Updated objective",
        priority: "Crítica",
        steps: [
            { action: "Updated action", expected: "Updated result", extra: "keep" },
            { action: "Second action", expected: "Second result" }
        ]
    });

    app.context.editScenario("one");
    app.element("editPriority").value = "Baixa";
    app.context.saveEdit();
    assert.equal(app.saved()[0].priority, "Baixa");
});

test("canceling an edit leaves the stored values unchanged", () => {
    const original = {
        id: "one",
        board: "todo",
        name: "Original",
        status: "Aberto",
        pre: "",
        objective: "",
        priority: "Alta",
        steps: [{ action: "Original action", expected: "Original result" }]
    };
    const app = createApp([original]);

    app.context.editScenario("one");
    app.element("editStatus").value = "Changed";
    app.element("editAction0").value = "Changed";
    app.context.closeEditModal();

    assert.deepEqual(app.saved()[0], original);
    app.context.editScenario("one");
    assert.equal(app.element("editStatus").value, "Aberto");
    assert.equal(app.element("editAction0").value, "Original action");
});

test("an empty scenario can be saved unchanged or given a first step", () => {
    const app = createApp([{
        id: "empty",
        board: "todo",
        name: "Empty",
        status: "",
        pre: "",
        objective: "",
        priority: "",
        steps: []
    }]);

    app.context.editScenario("empty");
    assert.equal(app.element("editAction0").value, "");
    assert.equal(app.element("editExpected0").value, "");
    app.context.saveEdit();
    assert.deepEqual(app.saved()[0].steps, []);
    assert.equal(app.saved()[0].priority, "");

    app.context.editScenario("empty");
    app.element("editExpected0").value = "First result";
    app.context.saveEdit();
    assert.deepEqual(app.saved()[0].steps, [{ action: "", expected: "First result" }]);
});
