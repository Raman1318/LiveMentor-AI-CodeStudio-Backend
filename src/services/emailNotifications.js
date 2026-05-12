import nodemailer from 'nodemailer';
import logger from '../utils/logger.js';

let cachedTransporter = null;

const isEmailEnabled = () => {
  const rawValue = String(process.env.ENABLE_EMAIL_NOTIFICATIONS || '').trim().toLowerCase();
  return !['false', '0', 'off', 'no'].includes(rawValue);
};

const getEmailConfig = () => ({
  user: String(process.env.EMAIL_USER || '').trim(),
  pass: String(process.env.EMAIL_PASS || '').trim(),
  fromName: process.env.EMAIL_FROM_NAME || 'liveMentor AI CodeStudio',
  fromAddress: String(process.env.EMAIL_FROM_ADDRESS || process.env.EMAIL_USER || '').trim()
});

const classifyEmailError = (error) => {
  const message = error?.message || String(error || '');
  const lowerMessage = message.toLowerCase();

  if (
    error?.responseCode === 535 ||
    lowerMessage.includes('username and password not accepted') ||
    lowerMessage.includes('invalid login') ||
    lowerMessage.includes('badcredentials')
  ) {
    return {
      code: 'gmail_bad_credentials',
      message: 'Gmail login failed. Use a Gmail App Password in EMAIL_PASS, not the normal Gmail password.'
    };
  }

  if (lowerMessage.includes('etimedout') || lowerMessage.includes('connection timeout')) {
    return {
      code: 'smtp_timeout',
      message: 'Gmail SMTP connection timed out.'
    };
  }

  return {
    code: error?.code ? String(error.code) : 'smtp_send_failed',
    message
  };
};

const getTransporter = () => {
  if (cachedTransporter) {
    return cachedTransporter;
  }

  const config = getEmailConfig();

  if (!isEmailEnabled() || !config.user || !config.pass) {
    console.error('[email] Gmail SMTP not configured', {
      enabled: isEmailEnabled(),
      hasUser: Boolean(config.user),
      hasPass: Boolean(config.pass)
    });

    logger.warn('Email transporter unavailable. Set ENABLE_EMAIL_NOTIFICATIONS=true, EMAIL_USER, and EMAIL_PASS.');
    return null;
  }

  cachedTransporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: config.user,
      pass: config.pass
    }
  });

  console.log('[email] Gmail transporter configured', {
    user: config.user,
    from: config.fromAddress || config.user
  });

  return cachedTransporter;
};

export async function sendEmail(to, subject, text) {
  console.log('[email] sendEmail called', { to, subject });

  try {
    const config = getEmailConfig();
    const transporter = getTransporter();

    if (!transporter) {
      const error = new Error('Gmail SMTP is not configured');
      console.error('[email] Email error:', error.message);
      return {
        success: false,
        to,
        error: error.message,
        diagnostic: {
          code: 'smtp_not_configured',
          message: 'Set EMAIL_USER and EMAIL_PASS with a Gmail App Password.'
        }
      };
    }

    const info = await transporter.sendMail({
      from: config.fromAddress || config.user,
      to,
      subject,
      text
    });

    console.log('[email] Email sent:', info.response);
    return {
      success: true,
      to,
      response: info.response,
      messageId: info.messageId
    };
  } catch (error) {
    const diagnostic = classifyEmailError(error);
    console.error('[email] Email error:', error);
    return {
      success: false,
      to,
      error: error?.message || String(error),
      diagnostic
    };
  }
}

const formatDeadline = (deadlineValue) => {
  if (!deadlineValue) {
    return 'No deadline set';
  }

  const deadline = new Date(deadlineValue);
  if (Number.isNaN(deadline.getTime())) {
    return 'No deadline set';
  }

  return deadline.toLocaleString('en-IN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
};

const buildAssignmentEmail = ({ assignment, classroom, teacherName }) => {
  const subjectName = classroom?.name || 'Classroom';
  const deadlineText = formatDeadline(assignment?.due_date);
  const title = assignment?.title || 'New Assignment';

  return {
    subject: `New assignment: ${title}`,
    text: [
      'A new assignment has been assigned to you.',
      '',
      `Teacher: ${teacherName || 'Your teacher'}`,
      `Subject/Classroom: ${subjectName}`,
      `Assignment: ${title}`,
      `Deadline: ${deadlineText}`,
      '',
      'Please log in to liveMentor AI CodeStudio to view and submit your assignment.'
    ].join('\n')
  };
};

export const sendAssignmentAssignedEmails = async ({ assignment, classroom, teacherName, studentEmails = [] }) => {
  const uniqueStudentEmails = Array.from(new Set(
    studentEmails
      .map((email) => String(email || '').trim().toLowerCase())
      .filter(Boolean)
  ));

  console.log('[email] sendAssignmentAssignedEmails called', {
    assignment: assignment?.title,
    classroom: classroom?.name,
    recipients: uniqueStudentEmails
  });

  if (uniqueStudentEmails.length === 0) {
    logger.info('Assignment email notifications skipped: no student recipients.', {
      assignment: assignment?.title,
      classroom: classroom?.name
    });
    return { sent: 0, skipped: 0, failed: 0, enabled: isEmailEnabled(), diagnostic: null };
  }

  const emailContent = buildAssignmentEmail({ assignment, classroom, teacherName });
  const results = await Promise.all(
    uniqueStudentEmails.map((studentEmail) => sendEmail(
      studentEmail,
      emailContent.subject,
      emailContent.text
    ))
  );

  const sent = results.filter((result) => result.success).length;
  const failed = results.length - sent;
  const failedRecipients = results
    .filter((result) => !result.success)
    .map((result) => ({
      email: result.to,
      error: result.error,
      diagnostic: result.diagnostic
    }));

  if (failed > 0) {
    logger.warn(`Assignment email notifications failed for ${failed} recipient(s).`, {
      assignment: assignment?.title,
      failedRecipients,
      diagnostic: failedRecipients[0]?.diagnostic || null
    });
  }

  logger.info('Assignment email notification flow completed.', {
    assignment: assignment?.title,
    classroom: classroom?.name,
    recipients: uniqueStudentEmails.length,
    sent,
    failed
  });

  return {
    sent,
    skipped: 0,
    failed,
    enabled: isEmailEnabled(),
    diagnostic: failedRecipients[0]?.diagnostic || null,
    results
  };
};

export const getAssignmentEmailStatus = () => {
  const config = getEmailConfig();

  return {
    enabled: isEmailEnabled(),
    configured: Boolean(isEmailEnabled() && config.user && config.pass),
    service: 'gmail',
    host: 'smtp.gmail.com',
    fromAddress: config.fromAddress || config.user || null,
    hasUser: Boolean(config.user),
    hasPassword: Boolean(config.pass)
  };
};

export default {
  sendEmail,
  sendAssignmentAssignedEmails,
  getAssignmentEmailStatus
};
