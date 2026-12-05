---
name: skill-creator
description: Create, revise, or validate reusable Agent Skills with SKILL.md and supporting files. Use when the user wants to turn a workflow into a skill or improve how an existing skill is discovered and used. 用于创建、修改或校验技能。
---

# Skill creator

Start from the task the skill should handle and the kinds of requests that should trigger it. For an existing skill, read its entry point and any resources relevant to the requested change. Keep its name, location, and settings unless the user asks to change them.

Use a directory named after the skill, with a `SKILL.md` at its root. The YAML frontmatter must include a `name` matching the directory and a `description` that says what the skill does and when to use it. Use a lowercase kebab-case name of at most 64 characters. Models use the description to decide whether to load the full instructions, so describe the workflow concretely.

Write the body around the decisions and steps the model needs. Keep task-specific examples and evaluation criteria when they help. Put substantial references in `references/`, executable helpers in `scripts/`, and templates or other inputs in `assets/` as needed. Link to these files by relative path from the skill directory.

Validate with a typical request and a similar request that should take a different path. Check that referenced files exist and test any helper you add with representative input. If the user asks for a ZIP, include the skill directory, its `SKILL.md`, and the required supporting files.

When the user asks to install the skill in Aivory Work, place the completed folder in the local work-skills directory Aivory provides in the session context. Aivory will pick it up between turns. Preserve an installed skill with the same name unless the user asks to replace it.
