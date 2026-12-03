// One project task, locked or greyed when it cannot be done (coreApi.ui.ProjectTask), the same in every module:
//   <coreApi.ui.ProjectTask selection={selection}> ...the form that adds to the selected project... </coreApi.ui.ProjectTask>
//   <coreApi.ui.ProjectTask selection={selection} need="any"> ...needs a project, not this one... </coreApi.ui.ProjectTask>
// `selection` is what ProjectTabs gives. It disables every form control inside (a disabled fieldset); something that
// is not a form control (a link, a clickable div) must check selection.canCreate itself. It is a screen aid only: the
// module's server checks coreApi.projects before it does the work.
import React from 'react';
import { projectTaskReason } from '../projectsClient';

export default function ProjectTask({ selection, need = 'selected', children }) {
    const reason = projectTaskReason(selection, need);
    return (
        <>
            {reason && <div data-testid="project-task-reason" style={{ color: 'var(--ink-muted)', fontSize: '13px', margin: '4px 0' }}>{reason}</div>}
            <fieldset disabled={!!reason} title={reason || undefined}
                style={{ border: 'none', margin: 0, padding: 0, minWidth: 0, opacity: reason ? 0.55 : 1 }}>
                {children}
            </fieldset>
        </>
    );
}
