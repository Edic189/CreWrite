// What a new diagram can start as.

export interface DiagramKind {
  name: string;
  source: string;
}

export const KINDS: DiagramKind[] = [
  { name: "Flowchart", source: "flowchart TD\n  A([Start]) --> B[First step]" },
  { name: "Mind map", source: "mindmap\n  root((Topic))\n    One idea\n      Detail\n    Another idea" },
  { name: "Sequence", source: "sequenceDiagram\n  participant A as Ana\n  participant B as Server\n  A->>B: Question\n  B-->>A: Answer" },
  { name: "States", source: "stateDiagram-v2\n  [*] --> Waiting\n  Waiting --> Working: start\n  Working --> Waiting: pause\n  Working --> [*]: finish" },
  { name: "Gantt chart", source: "gantt\n  title Plan\n  dateFormat YYYY-MM-DD\n  section Preparation\n    Research :a1, 2027-01-04, 5d\n    Design   :a2, after a1, 4d\n  section Work\n    Build    :after a2, 10d" },
  { name: "Timeline", source: "timeline\n  title What happened\n  2025 : Idea\n  2026 : First version\n       : Redesign" },
  { name: "Pie chart", source: 'pie showData\n  title Where the time goes\n  "Work" : 45\n  "Sleep" : 35\n  "The rest" : 20' },
  { name: "Classes", source: "classDiagram\n  class Animal {\n    +String name\n    +eat()\n  }\n  class Dog {\n    +bark()\n  }\n  Animal <|-- Dog" },
  { name: "Database tables", source: "erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  CUSTOMER {\n    int id PK\n    string name\n  }\n  ORDER {\n    int id PK\n    date day\n  }" },
];
