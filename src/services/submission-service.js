import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import {
  ComponentType,
  FORM_ACTION_COPY,
  getErrorMessage,
  hasRepeater,
  isAllowCopyEnabled,
  replaceCustomControllers
} from '@defra/forms-model'
import Boom from '@hapi/boom'
import argon2 from 'argon2'
import { StatusCodes } from 'http-status-codes'
import xlsx from 'xlsx'

import { config } from '~/src/config/index.js'
import { requireConfig } from '~/src/config/require-config.js'
import { logger } from '~/src/helpers/logging/logger.js'
import {
  formatPaymentAmount,
  formatPaymentDate
} from '~/src/helpers/payment-helper.js'
import { getSubmissionRecords } from '~/src/repositories/submission-repository.js'
import {
  getFormDefinition,
  getFormDefinitionVersion,
  getFormMetadataById
} from '~/src/services/forms-service.js'
import { sendNotification } from '~/src/services/notify.js'
import { createSubmissionXlsxFile } from '~/src/services/service-helpers.js'

/**
 * @typedef {object} SpreadsheetOptions
 * @property {object} [filter] - query filter
 * @property {boolean} [includeFormName] - add FormName column to spreadsheet
 * @property {Set<string>} [removeColumns] - remove these columns from spreadsheet
 * @property {boolean} [isFeedbackForm] - true if this is a feedback form
 * @property {boolean} [isCopyActionEnabled] - true if this is a copy-enabled form
 * @property {boolean} [diagnosticsOnly] - log and count rows that fail, without building, saving or emailing the file
 */

/**
 * @typedef {object} SubmissionsDiagnosticsResult
 * @property {number} totalRows - the number of rows processed
 * @property {number} failedRows - the number of rows that failed
 * @property {boolean} missingFormVersion - the number of rows with a missing form version
 * @property {boolean} missingFormDefinitionLiveVersion - 1 if the live form definition has no form version, otherwise 0
 * @property {boolean} missingFormDefinitionDraftVersion - 1 if the draft form definition has no form version, otherwise 0
 */

/**
 * @typedef { string | number | Date | undefined } CellValue
 */

/**
 * @typedef {object} Caches
 * @property {Map<number | undefined, FormModel>} models - cache for models
 * @property {Map<string, CellValue >[]} rows - cache for rows
 * @property {Map<string, Component>} components - cache for components
 * @property {Map<string, string>} headers - cache for headers
 * @property {Map<string, string>} formNames - cache for form names
 */

/**
 * @typedef {object} SpreadsheetContext
 * @property {Caches} caches - caches for the spreadsheet generation
 * @property {SpreadsheetOptions} [options] - options for the spreadsheet generation
 */

/**
 *
 * @returns Record<string,string>
 */
function getSubmissionDownloadEmailConfig() {
  return {
    designerUrl: requireConfig(config.get('designerUrl'), 'designerUrl'),
    templateId: requireConfig(
      config.get('notifyTemplateId'),
      'notifyTemplateId'
    ),
    emailReplyToId: requireConfig(
      config.get('notifyReplyToId'),
      'notifyReplyToId'
    )
  }
}

const SUBMISSION_STATUS_HEADER = 'Status'
const SUBMISSION_STATUS_HEADER_TEXT = 'Live or draft'

const SUBMISSION_ISPREVIEW_HEADER = 'isPreview'
const SUBMISSION_ISPREVIEW_HEADER_TEXT = 'Is preview'

const SUBMISSION_REF_HEADER = 'SubmissionRef'
const SUBMISSION_REF_HEADER_TEXT = 'Submission reference number'

const SUBMISSION_DATE_HEADER = 'SubmissionDate'
const SUBMISSION_DATE_HEADER_TEXT = 'Submission date'

const SUBMISSION_FORM_NAME = 'SubmissionFormName'
const SUBMISSION_FORM_NAME_TEXT = 'Form name'

const PAYMENT_DESCRIPTION_HEADER = 'PaymentDescription'
const PAYMENT_DESCRIPTION_HEADER_TEXT = 'Payment description'

const PAYMENT_AMOUNT_HEADER = 'PaymentAmount'
const PAYMENT_AMOUNT_HEADER_TEXT = 'Payment amount'

const PAYMENT_REFERENCE_HEADER = 'PaymentReference'
const PAYMENT_REFERENCE_HEADER_TEXT = 'Payment reference'

const PAYMENT_DATE_HEADER = 'PaymentDate'
const PAYMENT_DATE_HEADER_TEXT = 'Payment date'

const SUBMISSION_LANGUAGE_HEADER = 'SubmissionLanguage'
const SUBMISSION_LANGUAGE_HEADER_TEXT = 'Submission language'

const COPIED_FROM_HEADER = 'CopiedFromRefNum'
const COPIED_FROM_HEADER_TEXT = 'Copied from reference number'
const USER_CONFIRMATION_EMAIL_HEADER = 'UserConfirmationEmail'
const USER_CONFIRMATION_EMAIL_HEADER_TEXT = 'Confirmation email address'

const CSAT_FORM_ID = '691db72966b1bdc98fa3e72a'

// Maximum number of characters Excel (and the xlsx library) allows in a single cell
export const MAX_CELL_TEXT_LENGTH = 32767
export const TRUNCATED_CELL_PREFIX =
  '[WARNING. This answer has been truncated as it is too long.]'
const TRUNCATED_CELL_TEXT_LENGTH =
  MAX_CELL_TEXT_LENGTH - TRUNCATED_CELL_PREFIX.length
// Highest code point that fits in a single UTF-16 code unit; anything above is a surrogate pair
const MAX_BMP_CODE_POINT = 0xffff

/**
 * Generate a form submission file for a form id
 * @param {string} formId - the form id
 * @param {SpreadsheetOptions} [options] - spreadsheet options
 */
export async function generateFormSubmissionsFile(formId, options) {
  const metadata = await getFormMetadataById(formId)

  if (options?.diagnosticsOnly) {
    // No file is emailed, so the notification email isn't needed
    return generateSubmissionsFile(formId, '', metadata.title, options)
  }

  if (!metadata.notificationEmail) {
    throw new Error(`Missing notification email for form id ${formId}`)
  }

  return generateSubmissionsFile(
    formId,
    metadata.notificationEmail,
    metadata.title
  )
}

/**
 * Generate a feedback submission file for one or all forms
 * @param {string} emailAddress - the recipient email address
 */
export async function generateFeedbackSubmissionsFileForAll(emailAddress) {
  const removeColumns = new Set([
    'formId',
    'SubmissionRef',
    USER_CONFIRMATION_EMAIL_HEADER
  ])

  return generateSubmissionsFile(
    CSAT_FORM_ID,
    emailAddress,
    'user feedback (all forms)',
    {
      includeFormName: true,
      removeColumns,
      isFeedbackForm: true
    }
  )
}

/**
 * Generate a feedback submission file for one or all forms
 * @param {string} formId - the form id
 * @param {string} emailAddress - the recipient email address
 */
export async function generateFeedbackSubmissionsFileForForm(
  formId,
  emailAddress
) {
  const removeColumns = new Set([
    'formId',
    'SubmissionRef',
    USER_CONFIRMATION_EMAIL_HEADER
  ])

  const metadata = await getFormMetadataById(formId)

  return generateSubmissionsFile(
    CSAT_FORM_ID,
    emailAddress,
    `user feedback for ${metadata.title}`,
    {
      filter: { 'data.main.formId': formId },
      includeFormName: true,
      removeColumns,
      isFeedbackForm: true
    }
  )
}

/**
 * @param {string} columnName - the column name
 * @param { Set<string> | undefined } columnsToRemove - the columns to omit
 */
export function allowColumn(columnName, columnsToRemove) {
  if (!columnsToRemove) {
    return true
  }

  return !columnsToRemove.has(columnName)
}

/**
 * Get the form model after fetching the form definition
 * @param {string} formId - the form id
 * @param {number | undefined} versionNumber - the form version
 * @param {FormStatus} formStatus - the form status
 */
export async function getFormModelFromDb(formId, versionNumber, formStatus) {
  const formDefinition = versionNumber
    ? await getFormDefinitionVersion(formId, versionNumber)
    : await getFormDefinition(formId, formStatus)

  return new FormModel(replaceCustomControllers(formDefinition), {
    basePath: ''
  })
}

/**
 * Adds a cell to the spreadsheet row
 * @param {Map<string, CellValue>} row - the spreadsheet row
 * @param {string} columnName - the column name
 * @param {CellValue} columnValue - the column value
 * @param { SpreadsheetOptions | undefined } options - spreadsheet options
 */
export function addCellToRow(row, columnName, columnValue, options) {
  if (
    allowColumn(columnName, options?.removeColumns) ||
    (options?.includeFormName && columnName === SUBMISSION_FORM_NAME)
  ) {
    row.set(columnName, columnValue)
  }
}

/**
 * Coerce the value from text if the component is a
 * DatePartsField, MonthYearField or NumberField
 * @param {string | undefined} asText - the value as text
 * @param {{ type: ComponentType }} component - the form component
 * @returns {CellValue} the spreadsheet cell value
 */
export function coerceDataValue(asText, component) {
  if (asText) {
    if (
      component.type === ComponentType.DatePartsField ||
      component.type === ComponentType.MonthYearField
    ) {
      return new Date(asText)
    }
    if (component.type === ComponentType.NumberField) {
      return Number.parseFloat(asText)
    }
  }

  return asText
}

/**
 * Extracts the component value from the provided data and coerces to the appropriate type
 * @param {Record<string, any>} data - the answers data
 * @param {string} key - the component key (name)
 * @param {Field} component - the form component
 * @param {Translator} translator - the translator for the appropriate language
 * @returns {CellValue}
 */
export function getValue(data, key, component, translator) {
  const asText =
    key in data
      ? component.getDisplayStringFromFormValue(data[key], translator)
      : undefined

  return coerceDataValue(asText, component)
}

/**
 * Describes the shape of a stored answer without its content, as answers can hold personal data
 * @param {unknown} value - the stored answer
 * @returns {string}
 */
export function describeValueShape(value) {
  if (value === null) {
    return 'null'
  }
  if (Array.isArray(value)) {
    return `array(${value.length})`
  }
  if (typeof value === 'string') {
    return `string(length=${value.length})`
  }
  if (typeof value === 'object') {
    const keys = Object.entries(value).map(([k, v]) => `${k}:${typeof v}`)
    return `object{${keys.join(',')}}`
  }
  return typeof value
}

/**
 * Gets the cell value for a record, logging which record and field failed if the answer can't be formatted
 * @param {Record<string, any>} data - the answers data
 * @param {string} key - the component key (name)
 * @param {Field} component - the form component
 * @param {Translator} translator - the translator for the appropriate language
 * @param {WithId<FormSubmissionDocument>} record - the submission record
 * @param {number} [repeaterIndex] - the repeater item index, for repeater answers
 * @returns {CellValue}
 */
function getValueForRecord(
  data,
  key,
  component,
  translator,
  record,
  repeaterIndex
) {
  try {
    return getValue(data, key, component, translator)
  } catch (err) {
    const { versionNumber, submissionRef, submissionDate, status } =
      extractMeta(record)

    logger.error(
      err,
      `[generateSubmissionsFile] Failed to format answer: formId=${record.meta.formId} ` +
        `_id=${String(record._id)} ` +
        `submissionRef=${submissionRef} submittedAt=${submissionDate.toISOString()} status=${status} ` +
        `recordFormVersion=${versionNumber ?? 'none (latest definition used)'} ` +
        `field=${component.name} title=${component.title} componentType=${component.type} ` +
        `repeaterIndex=${repeaterIndex ?? '-'} valueShape=${describeValueShape(data[key])}`
    )

    throw err
  }
}

/**
 * Adds component and column header to the maps
 * @param {SpreadsheetContext} context - the context for spreadsheet generation
 * @param {Field} component - the form component
 * @param {string} [key] - the header key
 * @param {string} [value] - the header value
 */
function addHeader(
  context,
  component,
  key = component.name,
  value = component.label
) {
  if (!allowColumn(component.name, context.options?.removeColumns)) {
    return
  }

  const { components, headers } = context.caches
  if (!components.has(component.name)) {
    components.set(component.name, component)
  }

  if (!headers.has(key)) {
    // Trim value (column name) in case short description has a leading space
    headers.set(key, value.trim())
  }
}

/**
 * Fetches form name from the cache or reads it into the cache
 * @param {SpreadsheetContext} context - the context for spreadsheet generation
 * @param {string} formId - the form id
 */
export async function lookupFormNameById(context, formId) {
  const { formNames } = context.caches

  if (formNames.has(formId)) {
    return /** @type {string} */ (formNames.get(formId))
  } else {
    try {
      const meta = await getFormMetadataById(formId)

      formNames.set(formId, meta.title)

      return meta.title
    } catch {
      // Form not found (it's possible there are submissions from a now-deleted draft form)
      // Cache the 'not found' result to avoid having to have a failed lookup on that same form again
      formNames.set(formId, '')
      return ''
    }
  }
}

/**
 * Fetches form definition and builds the form model or gets them from cache
 * @param {SpreadsheetContext} context - the context for spreadsheet generation
 * @param {string} formId - the form id
 * @param {number | undefined} versionNumber - the form version
 * @param {FormStatus} formStatus - the form status
 */
export async function getFormModel(context, formId, versionNumber, formStatus) {
  const { models } = context.caches
  const nonExistentVersionNumber = -(versionNumber ?? 0)

  if (models.has(versionNumber)) {
    return models.get(versionNumber)
  } else if (models.has(nonExistentVersionNumber)) {
    // This path is a special case where:
    // - This function has been called previously for this versionNumber and entered the catch block below
    // - The form version requested does not exist
    // - We've cached the latest version for this version number using the non-existent version (ie the negative version number)
    // We want to be able to count in logs how many submissions are affected by this issue
    // and this special case allows us to do that.
    logger.warn(
      `Form version ${versionNumber} was not found for form ID ${formId}. Will use cached latest version instead`
    )
    return models.get(nonExistentVersionNumber)
  } else {
    let formModel
    try {
      formModel = await getFormModelFromDb(formId, versionNumber, formStatus)
    } catch (err) {
      if (!Boom.isBoom(err, StatusCodes.NOT_FOUND)) {
        throw err
      }

      // Normally, this should never happen. However, there has been a bug whereby submissions have
      // ended up with an incorrect version. This path guards against that.
      logger.warn(
        `Form version ${versionNumber} was not found for form ID ${formId}. Will use latest version instead`
      )

      // Get the latest version and use that in place of the non-existent version, but
      // cache it in a way that we can identify it as such.
      formModel = await getFormModelFromDb(formId, undefined, formStatus)
      versionNumber = nonExistentVersionNumber
    }

    models.set(versionNumber, formModel)

    return formModel
  }
}

/**
 * @param {string} formId - the id of the form
 * @param {Map<string, CellValue>} row - data row
 * @param {SpreadsheetContext} context - context of the spreadsheet
 * @param {WithId<FormSubmissionDocument>} record - a submission record
 * @param { SpreadsheetOptions | undefined } [options] - add a filter and/or additionalColumns
 */
export async function addFirstCellsToRow(
  formId,
  row,
  context,
  record,
  options
) {
  const {
    versionNumber,
    submissionRef,
    submissionDate,
    status,
    isPreview,
    language
  } = extractMeta(record)
  const formModel = await getFormModel(context, formId, versionNumber, status)

  const languageText = language === 'cy' ? 'Welsh' : 'English'

  addCellToRow(row, SUBMISSION_REF_HEADER, submissionRef, options)
  addCellToRow(row, SUBMISSION_DATE_HEADER, submissionDate, options)
  addCellToRow(row, SUBMISSION_STATUS_HEADER, status, options)
  addCellToRow(
    row,
    SUBMISSION_ISPREVIEW_HEADER,
    isPreview ? 'Yes' : 'No',
    options
  )
  addCellToRow(row, SUBMISSION_LANGUAGE_HEADER, languageText, options)
  if (isAllowCopyEnabled(/** @type {FormDefinition} */ (formModel?.def))) {
    addCopiedFromCellToRow(row, record, options)
  }
  return {
    formModel
  }
}

/**
 * Add form component cells to a row
 * @param {FormModel} formModel - the form model
 * @param {Map<string, CellValue>} row - the row to add cells to
 * @param {SpreadsheetContext} context - the spreadsheet context
 * @param {WithId<FormSubmissionDocument>} record - the submission record
 * @param {SpreadsheetOptions | undefined} [options] - spreadsheet options
 */
function addFormComponentCellsToRow(formModel, row, context, record, options) {
  const designerUrl = config.get('designerUrl')

  const translator = formModel.createTranslator()

  formModel.componentMap.forEach((comp, key) => {
    if (!comp.isFormComponent) {
      return
    }

    const component = /** @type {Field} */ (comp)

    if (component.page && hasRepeater(component.page.pageDef)) {
      const repeaterName = component.page.pageDef.repeat.options.name
      const hasRepeaterData = repeaterName in record.data.repeaters
      const items = hasRepeaterData ? record.data.repeaters[repeaterName] : []

      for (let index = 0; index < items.length; index++) {
        const componentKey = `${component.name} ${index + 1}`
        const componentValue = `${component.label} ${index + 1}`

        if (component.type === ComponentType.GeospatialField) {
          const features = items[index][component.name]
          const value = JSON.stringify(features)

          addCellToRow(row, componentKey, value, options)
          addHeader(context, component, componentKey, componentValue)

          // Add map review link
          const link = generateMapReviewLink(features, component)
          addCellToRow(row, `${componentKey} link`, link, options)
          addHeader(
            context,
            component,
            `${componentKey} link`,
            `${componentValue} link`
          )
        } else {
          const value = getValueForRecord(
            items[index],
            key,
            component,
            translator,
            record,
            index
          )

          addCellToRow(row, componentKey, value, options)
          addHeader(context, component, componentKey, componentValue)
        }
      }
    } else if (component.type === ComponentType.FileUploadField) {
      const files = record.data.files[component.name]
      const fileLinks = Array.isArray(files)
        ? files.map((f) => f.userDownloadLink).join(' \r\n')
        : ''

      addCellToRow(row, component.name, fileLinks, options)
      addHeader(context, component)
    } else if (component.type === ComponentType.GeospatialField) {
      const features = record.data.main[component.name]
      const value = features ? JSON.stringify(features) : ''

      addCellToRow(row, component.name, value, options)
      addHeader(context, component)

      // Add map review link
      const link = generateMapReviewLink(features, component)
      addCellToRow(row, `${component.name} link`, link, options)
      addHeader(
        context,
        component,
        `${component.name} link`,
        `${component.label} link`
      )
    } else {
      const value = getValueForRecord(
        record.data.main,
        key,
        component,
        translator,
        record
      )

      addCellToRow(row, component.name, value, options)
      addHeader(context, component)
    }
  })

  /**
   *
   * @param {RichFormValue | null} features
   * @param {Field} component
   */
  function generateMapReviewLink(features, component) {
    return features
      ? `${designerUrl}/submission/${record.meta.referenceNumber}/map-review/${component.page?.id}/${component.id}`
      : ''
  }
}

/**
 * Adds a header if not already present
 * @param {Map<string, string>} headers - the headers map
 * @param {string} key - the header key
 * @param {string} value - the header display text
 */
function addHeaderIfMissing(headers, key, value) {
  if (!headers.has(key)) {
    headers.set(key, value)
  }
}

/**
 * Add payment cells to a row if payment data exists
 * @param {Map<string, CellValue>} row - the row to add cells to
 * @param {Caches} caches - the spreadsheet caches
 * @param {WithId<FormSubmissionDocument>} record - the submission record
 * @param {SpreadsheetOptions | undefined} [options] - spreadsheet options
 */
function addPaymentCellsToRow(row, caches, record, options) {
  const payment = record.data.payment
  if (!payment) {
    return
  }

  addCellToRow(row, PAYMENT_DESCRIPTION_HEADER, payment.description, options)
  addHeaderIfMissing(
    caches.headers,
    PAYMENT_DESCRIPTION_HEADER,
    PAYMENT_DESCRIPTION_HEADER_TEXT
  )

  addCellToRow(
    row,
    PAYMENT_AMOUNT_HEADER,
    formatPaymentAmount(payment.amount),
    options
  )
  addHeaderIfMissing(
    caches.headers,
    PAYMENT_AMOUNT_HEADER,
    PAYMENT_AMOUNT_HEADER_TEXT
  )

  addCellToRow(row, PAYMENT_REFERENCE_HEADER, payment.reference, options)
  addHeaderIfMissing(
    caches.headers,
    PAYMENT_REFERENCE_HEADER,
    PAYMENT_REFERENCE_HEADER_TEXT
  )

  if (payment.createdAt) {
    addCellToRow(
      row,
      PAYMENT_DATE_HEADER,
      formatPaymentDate(payment.createdAt),
      options
    )
    addHeaderIfMissing(
      caches.headers,
      PAYMENT_DATE_HEADER,
      PAYMENT_DATE_HEADER_TEXT
    )
  }
}

/**
 * Add the user confirmation email cell to a row
 * @param {Map<string, CellValue>} row - the row to add cells to
 * @param {WithId<FormSubmissionDocument>} record - the submission record
 * @param {SpreadsheetOptions | undefined} [options] - spreadsheet options
 */
function addUserConfirmationEmailCellToRow(row, record, options) {
  const email = record.meta.custom?.userConfirmationEmail
  const value = typeof email === 'string' ? email : ''

  addCellToRow(row, USER_CONFIRMATION_EMAIL_HEADER, value, options)
}

/**
 * Add the 'Copied from reference number' cell to a row
 * @param {Map<string, CellValue>} row - the row to add cells to
 * @param {WithId<FormSubmissionDocument>} record - the submission record
 * @param {SpreadsheetOptions | undefined} [options] - spreadsheet options
 */
function addCopiedFromCellToRow(row, record, options) {
  const formAction = record.meta.custom?.actionName
  const copiedFromReference = record.meta.custom?.actionReferenceNumber
  const value =
    formAction === FORM_ACTION_COPY && typeof copiedFromReference === 'string'
      ? copiedFromReference
      : ''

  addCellToRow(row, COPIED_FROM_HEADER, value, options)
}

/**
 * Add the user confirmation email header. The column is always
 * present, even when no submission has a confirmation email.
 * @param {Caches} caches - the spreadsheet caches
 * @param {SpreadsheetOptions | undefined} [options] - spreadsheet options
 */
function addUserConfirmationEmailHeader(caches, options) {
  if (!allowColumn(USER_CONFIRMATION_EMAIL_HEADER, options?.removeColumns)) {
    return
  }

  addHeaderIfMissing(
    caches.headers,
    USER_CONFIRMATION_EMAIL_HEADER,
    USER_CONFIRMATION_EMAIL_HEADER_TEXT
  )
}

/**
 * Iterate the submission records for a form id, paired with the name of the
 * form each record belongs to. Feedback submissions whose form no longer
 * exists are excluded.
 * @param {string} formId - the form id
 * @param {SpreadsheetContext} context - the spreadsheet context
 * @yields {{ record: WithId<FormSubmissionDocument>, formName: string }} each record with its form name
 */
async function* getNamedSubmissionRecords(formId, context) {
  for await (const record of getSubmissionRecords(
    formId,
    context.options?.filter
  )) {
    const recordFormId = record.data.main.formId
    const formName = await lookupFormNameById(
      context,
      typeof recordFormId === 'string' ? recordFormId : record.meta.formId
    )

    if (formName) {
      yield { record, formName }
    }
  }
}

/**
 * Build the spreadsheet row for a submission record
 * @param {string} formId - the form id
 * @param {string} formName - the name of the form the record belongs to
 * @param {SpreadsheetContext} context - the spreadsheet context
 * @param {WithId<FormSubmissionDocument>} record - the submission record
 * @returns {Promise<{ row: Map<string, CellValue>, isCopyAllowed: boolean }>}
 */
async function buildSubmissionRow(formId, formName, context, record) {
  const { caches, options } = context

  /** @type {Map<string, CellValue >} */
  const row = new Map()

  const { formModel } = await addFirstCellsToRow(
    formId,
    row,
    context,
    record,
    options
  )
  const isCopyAllowed = isAllowCopyEnabled(
    /** @type {FormDefinition} */ (formModel?.def)
  )

  addCellToRow(row, SUBMISSION_FORM_NAME, formName, options)
  if (formModel) {
    addFormComponentCellsToRow(formModel, row, context, record, options)
  }
  addPaymentCellsToRow(row, caches, record, options)
  addUserConfirmationEmailCellToRow(row, record, options)

  return { row, isCopyAllowed }
}

/**
 * Log a diagnostics warning for a submission record
 * @param {string} summary - short description of the problem
 * @param {string} formId - the form id
 * @param {WithId<FormSubmissionDocument>} record - the submission record
 * @param {string} error - the error message
 */
function logRowDiagnostic(summary, formId, record, error) {
  logger.warn(
    `[submissionsDiagnostics] ${summary}: formId=${formId} _id=${String(record._id)} ` +
      `submissionRef=${record.meta.referenceNumber} error=${error}`
  )
}

/**
 * Process every submission row for a form id, logging and counting the rows
 * that fail, without building, saving or emailing the file
 * @param {string} formId - the form id
 * @param {SpreadsheetContext} context - the spreadsheet context
 */
async function diagnoseSubmissionRows(formId, context) {
  let totalRows = 0
  let failedRows = 0
  let missingFormVersion = false

  for await (const { record, formName } of getNamedSubmissionRecords(
    formId,
    context
  )) {
    totalRows++

    if (record.meta.versionMetadata?.versionNumber === undefined) {
      missingFormVersion = true
      logRowDiagnostic(
        'Row has no form version',
        formId,
        record,
        'Missing form version in submission metadata'
      )
    }

    try {
      await buildSubmissionRow(formId, formName, context, record)
    } catch (err) {
      failedRows++
      logRowDiagnostic('Row failed', formId, record, getErrorMessage(err))
    }
  }

  logger.info(
    `[submissionsDiagnostics] Form ${formId} complete: failedRows=${failedRows} totalRows=${totalRows} missingFormVersion=${missingFormVersion}`
  )

  return { totalRows, failedRows, missingFormVersion }
}

/**
 * Generate a submission file for a form id
 * @param {string} formId - the form id
 * @param {string} emailAddress - the recipient email address
 * @param {string} emailTitle - title text used in email content
 * @param { SpreadsheetOptions | undefined } [options] - add a filter and/or additionalColumns
 */
export async function generateSubmissionsFile(
  formId,
  emailAddress,
  emailTitle,
  options
) {
  logger.info(`Generating and sending submissions file for form ${formId}`)

  const caches = createCaches()
  const context = { caches, options }

  if (options?.diagnosticsOnly) {
    return diagnoseSubmissionRows(formId, context)
  }

  let isCopyActionEnabled = options?.isCopyActionEnabled ?? false

  for await (const { record, formName } of getNamedSubmissionRecords(
    formId,
    context
  )) {
    const { row, isCopyAllowed } = await buildSubmissionRow(
      formId,
      formName,
      context,
      record
    )
    caches.rows.push(row)
    isCopyActionEnabled ||= isCopyAllowed
  }

  addUserConfirmationEmailHeader(caches, options)

  // Build the Excel workbook
  const workbook = buildExcelFile(
    formId,
    sortHeaders(caches.components, caches.headers),
    caches.rows.toReversed(),
    { ...options, isCopyActionEnabled }
  )

  // Save the Excel workbook to S3
  const fileId = await saveFileToS3(workbook, formId, emailAddress)

  // Finally send the submission file download email
  await sendSubmissionsFileEmail(formId, emailTitle, emailAddress, fileId)

  logger.info(`Generated and sent submissions file for form ${formId}`)

  return { fileId }
}

/**
 * Create the caches used while generating the submission file
 */
function createCaches() {
  /**
   * Cache for FormModels
   * @type {Map<number | undefined, FormModel>}
   */
  const models = new Map()

  /**
   * Array of worksheet rows
   * @type {Map<string, CellValue >[]}
   */
  const rows = []

  /**
   * Map of unique components
   * @type {Map<string, Component>}
   */
  const components = new Map()

  /**
   * Map of worksheet columns
   * @type {Map<string, string>}
   */
  const headers = new Map()

  /**
   * Cache for Form ids vs names
   * @type {Map<string, string>}
   */
  const formNames = new Map()

  return { components, headers, models, rows, formNames }
}

/**
 * Extract the metadata details
 * @param {FormSubmissionDocument} record
 */
function extractMeta(record) {
  const meta = record.meta

  return {
    versionNumber: meta.versionMetadata?.versionNumber,
    submissionRef: meta.referenceNumber,
    submissionDate: new Date(meta.timestamp),
    isPreview: meta.isPreview,
    status: meta.status,
    language: meta.language
  }
}

/**
 * Sort headers to ensure repeaters are:
 * Pizza 1, Quantity 1, Pizza 2, Quantity 2 rather than
 * Pizza 1, Pizza 2, Quantity 1, Quantity 2
 * @param {Map<string, Component>} components - the unique components map
 * @param {Map<string, string>} headers - the unsorted headers
 */
function sortHeaders(components, headers) {
  const componentNames = Array.from(components.keys())

  return Array.from(headers.entries()).sort((a, b) => {
    const partsA = a[0].split(' ')
    const partsB = b[0].split(' ')
    const nameA = partsA[0]
    const nameB = partsB[0]

    // If a and b are components from the same repeater
    // page, then order them by their repeater index
    if (partsA.length === 2 && partsB.length === 2) {
      const repeaterComponentA = components.get(nameA)
      const repeaterComponentB = components.get(nameB)

      if (
        repeaterComponentA?.page &&
        repeaterComponentA.page === repeaterComponentB?.page
      ) {
        return Number(partsA[1]) - Number(partsB[1])
      }
    }

    // Otherwise sort them using their unique index
    const idxA = componentNames.indexOf(nameA)
    const idxB = componentNames.indexOf(nameB)

    // Both not found -> keep original order
    if (idxA === -1 && idxB === -1) {
      return 0
    }

    // A not found, B found -> A goes after B
    if (idxA === -1) {
      return 1
    }

    // A found, B not found -> A goes before B
    if (idxB === -1) {
      return -1
    }

    return idxA - idxB
  })
}

/**
 * @param { SpreadsheetOptions | undefined } options
 */
export function buildPreHeaders(options) {
  const wsPreHeaders = []

  const addSubmissionRef = allowColumn(
    SUBMISSION_REF_HEADER,
    options?.removeColumns
  )
  const addFormName = options?.includeFormName

  if (addSubmissionRef) {
    wsPreHeaders.push(SUBMISSION_REF_HEADER_TEXT)
  }
  wsPreHeaders.push(
    SUBMISSION_DATE_HEADER_TEXT,
    SUBMISSION_STATUS_HEADER_TEXT,
    SUBMISSION_ISPREVIEW_HEADER_TEXT,
    SUBMISSION_LANGUAGE_HEADER_TEXT
  )
  if (options?.isCopyActionEnabled) {
    wsPreHeaders.push(COPIED_FROM_HEADER_TEXT)
  }
  if (addFormName) {
    wsPreHeaders.push(SUBMISSION_FORM_NAME_TEXT)
  }
  return wsPreHeaders
}

/**
 * Truncates a text cell value that exceeds the maximum length Excel supports.
 * The truncated value is prefixed with TRUNCATED_CELL_PREFIX, and the prefix
 * is included in the maximum length. Non-text and short values are returned unchanged.
 * @param {CellValue} value - the cell value
 * @param {string} formId - the form id
 * @param {string | undefined} submissionRef - the submission reference number (if available)
 * @returns {CellValue} the cell value, truncated if required
 */
export function truncateCellValue(value, formId, submissionRef) {
  if (typeof value !== 'string' || value.length <= MAX_CELL_TEXT_LENGTH) {
    return value
  }

  let end = TRUNCATED_CELL_TEXT_LENGTH

  // Avoid splitting a UTF-16 surrogate pair, which would produce invalid text.
  // codePointAt returns the full code point when a high surrogate is followed by
  // a low surrogate, so a value above the BMP means the pair straddles the cut.
  const lastCodePoint = value.codePointAt(end - 1)
  if (lastCodePoint !== undefined && lastCodePoint > MAX_BMP_CODE_POINT) {
    end--
  }

  logger.info(
    `Truncated a cell value of ${value.length} characters for form ${formId}, submission reference ${submissionRef ?? 'unavailable'}`
  )

  return `${TRUNCATED_CELL_PREFIX}${value.substring(0, end)}`
}

/**
 * Build an xlsx workbook from the headers and rows
 * @param {string} formId - the form id
 * @param {[string, string][]} headers - the file headers (including payment headers)
 * @param {Map<string, CellValue >[]} rows - the data rows
 * @param {SpreadsheetOptions} [options]
 */
function buildExcelFile(formId, headers, rows, options) {
  logger.info(`Building the XLSX file for form ${formId}`)

  const wsPreHeaders = buildPreHeaders(options)
  const preHeaderSet = new Set(wsPreHeaders)

  const wsHeaders = wsPreHeaders.concat(headers.map(([, label]) => label))

  /** @type {(CellValue)[][]} */
  const wsRows = []

  rows.forEach((row) => {
    /** @type {(CellValue)[]} */
    const wsRow = []

    if (preHeaderSet.has(SUBMISSION_REF_HEADER_TEXT)) {
      wsRow.push(row.get(SUBMISSION_REF_HEADER))
    }
    wsRow.push(
      row.get(SUBMISSION_DATE_HEADER),
      row.get(SUBMISSION_STATUS_HEADER),
      row.get(SUBMISSION_ISPREVIEW_HEADER),
      row.get(SUBMISSION_LANGUAGE_HEADER)
    )
    if (preHeaderSet.has(COPIED_FROM_HEADER_TEXT)) {
      wsRow.push(row.get(COPIED_FROM_HEADER))
    }
    if (preHeaderSet.has(SUBMISSION_FORM_NAME_TEXT)) {
      wsRow.push(row.get(SUBMISSION_FORM_NAME))
    }

    headers.forEach(([key]) => {
      wsRow.push(row.get(key))
    })

    const submissionRef = /** @type {string | undefined} */ (
      row.get(SUBMISSION_REF_HEADER)
    )
    wsRows.push(
      wsRow.map((value) => truncateCellValue(value, formId, submissionRef))
    )
  })

  // Create an excel file from the data and save
  const worksheet = xlsx.utils.aoa_to_sheet([wsHeaders, ...wsRows], {
    dateNF: 'dd/mm/yyyy'
  })
  const workbook = xlsx.utils.book_new()

  xlsx.utils.book_append_sheet(workbook, worksheet)

  logger.info(`Built the XLSX file for form ${formId}`)

  return workbook
}

/**
 * Save the Excel file to S3
 * @param {WorkBook} workbook - the Excel wookbook
 * @param {string} formId - the form id
 * @param {string} notificationEmail - the form notification email for the retrieval key
 */
async function saveFileToS3(workbook, formId, notificationEmail) {
  logger.info(`Saving the XLSX file to S3 for form ${formId}`)

  const buffer = xlsx.write(workbook, {
    bookType: 'xlsx',
    type: 'buffer'
  })

  // Force case insensitivity for the password
  const retrievalKey = notificationEmail.toLowerCase()
  const retrievalKeyIsCaseSensitive = false
  const hashedRetrievalKey = await argon2.hash(retrievalKey)

  const { fileId } = await createSubmissionXlsxFile(
    buffer,
    hashedRetrievalKey,
    retrievalKeyIsCaseSensitive
  )

  logger.info(`Saved the XLSX file to S3 for form ${formId}`)

  return fileId
}

/**
 * Send the submission download email via Notify
 * @param {string} formId - the form id
 * @param {string} title - the form title
 * @param {string} emailAddress - the recipient email address
 * @param {string} fileId - the generated file id
 */
async function sendSubmissionsFileEmail(formId, title, emailAddress, fileId) {
  logger.info(`Sending the submission download email for form ${formId}`)

  const emailContent = constructEmailContent(emailAddress, fileId, title)

  await sendNotification(emailContent)

  logger.info(`Sent the submission download email for form ${formId}`)
}

/**
 * Construct the submission file download email
 * @param {string} emailAddress - the recipient email address
 * @param {string} fileId - the file id
 * @param {string} formTitle - the form title
 */
export function constructEmailContent(emailAddress, fileId, formTitle) {
  const { designerUrl, templateId, emailReplyToId } =
    getSubmissionDownloadEmailConfig()

  const emailSubject = `File is ready to download - ${formTitle}`

  const emailBody = `The file you requested for '${formTitle}' is ready to download.

  [Download file](${designerUrl}/file-download/${fileId})

  ^ The link will expire in 90 days.

  From the Defra Forms team.
  `

  return {
    emailAddress,
    templateId,
    personalisation: {
      subject: emailSubject,
      body: emailBody
    },
    emailReplyToId
  }
}

/**
 * @import { WorkBook } from 'xlsx'
 * @import { FormDefinition } from '@defra/forms-model'
 * @import { FormStatus } from '@defra/forms-engine-plugin/types'
 * @import { WithId } from 'mongodb'
 * @import { RichFormValue } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { Component, Field } from '@defra/forms-engine-plugin/engine/components/helpers/components.js'
 * @import { Translator } from '@defra/forms-engine-plugin/types'
 * @import { FormSubmissionDocument } from '~/src/api/types.js'
 */
