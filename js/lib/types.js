// @ts-check
// GAS（code.gs）とフロントエンド間でやり取りするデータ型の定義（JSDoc 用）

/**
 * @typedef {Object} Limits
 * @property {number} name
 * @property {number} category
 * @property {number} section
 * @property {number} member
 * @property {number} note
 * @property {number} reason
 * @property {number} hoursMax
 */

/**
 * @typedef {Object} Task
 * @property {string} id
 * @property {string} category
 * @property {string} section
 * @property {string} name
 * @property {string} member
 * @property {string[]} resolvedMembers
 * @property {string} startDate
 * @property {string} endDate
 * @property {number} hours
 * @property {string} status
 * @property {string} type
 * @property {string} note
 */

/**
 * @typedef {Object} EntryTaskSummary
 * @property {string} member
 * @property {string[]} resolvedMembers
 * @property {string} startDate
 * @property {string} endDate
 * @property {string} status
 */

/**
 * @typedef {Object} ProjectData
 * @property {Task[]} tasks
 * @property {number} skippedRows
 * @property {string[]} members
 * @property {string[]} masterMembers
 * @property {Record<string, string[]>} groups
 * @property {Record<string, string[]>} groupSections
 * @property {string[]} leaders
 * @property {string} leaderNotice
 * @property {Partial<Limits>} [limits]
 * @property {string} me
 * @property {boolean} readOnly
 */

/**
 * @typedef {Object} EntryFormData
 * @property {string[]} masterMembers
 * @property {Record<string, string[]>} groups
 * @property {Record<string, string[]>} groupSections
 * @property {EntryTaskSummary[]} tasks
 * @property {Partial<Limits>} [limits]
 * @property {string} me
 * @property {boolean} readOnly
 */

/**
 * @typedef {Object} LoginResult
 * @property {boolean} success
 * @property {string} [token]
 * @property {string} [name]
 * @property {string} [error]
 */

/**
 * @typedef {Object} AddTaskResult
 * @property {boolean} success
 * @property {string} [id]
 * @property {Task} [task]
 * @property {string} [error]
 */

/**
 * @typedef {Object} UpdateTaskResult
 * @property {boolean} success
 * @property {string} [id]
 * @property {number} [changed]
 * @property {Task} [task]
 * @property {string} [error]
 */

/**
 * @typedef {Object} UpdateStatusResult
 * @property {boolean} success
 * @property {string} [id]
 * @property {string} [newStatus]
 * @property {string} [prevStatus]
 * @property {string} [error]
 */

/**
 * @typedef {Object} DeleteRequestResult
 * @property {boolean} success
 * @property {string[]} [leaders]
 * @property {string} [note]
 * @property {string} [error]
 */

/**
 * @typedef {Object} CancelDeleteResult
 * @property {boolean} success
 * @property {string} [id]
 * @property {string} [status]
 * @property {string} [note]
 * @property {string} [error]
 */

export {};
