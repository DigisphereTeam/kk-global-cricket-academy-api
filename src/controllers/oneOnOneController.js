const pool = require("../config/dbConfig");
const { sendErrorResponse, sendSuccessResponse, } = require("../utils/apiResponse");

exports.applyOneOnOne = async (req, res) => {
  const {
    player_id,
    coach_id,
    application_date,
    focus_area,
    payment_type,
    fee_amount,
    preferred_slot,
    monthly_performance_review,
    remarks,
  } = req.body;

  try {
    if (
      !player_id ||
      !coach_id ||
      !focus_area ||
      !payment_type ||
      fee_amount == null ||
      !preferred_slot
    ) {
      return sendErrorResponse(
        res,
        400,
        "All required fields must be provided.",
      );
    }

    if (fee_amount <= 0) {
      return sendErrorResponse(
        res,
        400,
        "Fee amount must be greater than zero.",
      );
    }

    const [student, coach] = await Promise.all([
      pool.query(`SELECT 1 FROM tbl_players WHERE player_id = $1`, [
        player_id,
      ]),
      pool.query(`SELECT 1 FROM tbl_coach WHERE coach_id = $1`, [coach_id]),
    ]);

    if (student.rowCount === 0) {
      return sendErrorResponse(res, 404, "Student not found.");
    }

    if (coach.rowCount === 0) {
      return sendErrorResponse(res, 404, "Coach not found.");
    }

    const existingApplication = await pool.query(
      `
      SELECT 1
      FROM tbl_one_on_one_applications
      WHERE player_id = $1
        AND application_date >= DATE_TRUNC('month', CURRENT_DATE)
        AND application_date < DATE_TRUNC('month', CURRENT_DATE) + INTERVAL '1 month'
      LIMIT 1
      `,
      [player_id],
    );

    if (existingApplication.rowCount > 0) {
      return sendErrorResponse(
        res,
        409,
        "An application already exists for this player in the current month.",
      );
    }

    const application = await pool.query(
      `
      INSERT INTO tbl_one_on_one_applications
      (
        player_id,
        coach_id,
        application_date,
        focus_area,
        payment_type,
        fee_amount,
        preferred_slot,
        remarks,
        monthly_performance_review
      )
      VALUES
      ($1,$2,COALESCE($3::date, CURRENT_DATE),$4,$5,$6,$7,$8,$9)
      RETURNING *;
      `,
      [
        player_id,
        coach_id,
        application_date || null,
        focus_area.trim(),
        payment_type,
        fee_amount,
        preferred_slot,
        remarks,
        monthly_performance_review || null,
      ],
    );

    // Get logged-in user
    const userResult = await pool.query(
      `
    SELECT full_name
    FROM tbl_users
    WHERE user_id = $1
    `,
      [req.user.user_id]
    );

    const performedBy = userResult.rows[0].full_name;

    const details = await pool.query(
      `
  SELECT
    p.full_name AS player_name,
    c.full_name AS coach_name
  FROM tbl_players p
  JOIN tbl_coach c
    ON c.coach_id = $2
  WHERE p.player_id = $1
  `,
      [player_id, coach_id]
    );

    await pool.query(
      `
  INSERT INTO tbl_notification_logs
  (
    module_name,
    action,
    description,
    performed_by
  )
  VALUES
  ($1,$2,$3,$4)
  `,
      [
        "One-on-One Training",
        "Created",
        `${details.rows[0].player_name} registered for one-on-one training with Coach ${details.rows[0].coach_name}.`,
        performedBy,
      ]
    );

    return sendSuccessResponse(
      res,
      201,
      "One-on-one training application submitted successfully.",
      application.rows[0],
    );
  } catch (error) {
    return sendErrorResponse(
      res,
      500,
      error.message || "Internal Server Error"
    );
  }
};

exports.renewOneOnOne = async (req, res) => {
  const { application_id } = req.params;

  if (!application_id) {
    return sendErrorResponse(
      res,
      400,
      "Application ID is required."
    );
  }

  if (
    isNaN(application_id) ||
    Number(application_id) <= 0
  ) {
    return sendErrorResponse(
      res,
      400,
      "Invalid application ID."
    );
  }

  const {
    coach_id,
    focus_area,
    payment_type,
    fee_amount,
    preferred_slot,
    monthly_performance_review,
    remarks,
  } = req.body;

  try {
    if (
      !coach_id ||
      !focus_area ||
      !payment_type ||
      fee_amount == null ||
      !preferred_slot
    ) {
      return sendErrorResponse(
        res,
        400,
        "All required fields must be provided."
      );
    }

    if (
      isNaN(coach_id) ||
      Number(coach_id) <= 0
    ) {
      return sendErrorResponse(
        res,
        400,
        "Invalid coach ID."
      );
    }

    if (Number(fee_amount) <= 0) {
      return sendErrorResponse(
        res,
        400,
        "Fee amount must be greater than zero."
      );
    }

    const applicationResult = await pool.query(
      `
      SELECT
        oa.application_id,
        oa.player_id,
        oa.coach_id,
        oa.application_date,
        oa.application_type,
        p.full_name AS player_name,
        p.is_active AS player_is_active,
        c.full_name AS coach_name
      FROM tbl_one_on_one_applications oa
      INNER JOIN tbl_players p
        ON oa.player_id = p.player_id
      INNER JOIN tbl_coach c
        ON oa.coach_id = c.coach_id
      WHERE oa.application_id = $1
      `,
      [application_id]
    );

    if (applicationResult.rowCount === 0) {
      return sendErrorResponse(
        res,
        404,
        "Application not found."
      );
    }

    const application = applicationResult.rows[0];

    if (application.player_is_active !== true) {
      return sendErrorResponse(
        res,
        400,
        "Inactive player cannot be renewed."
      );
    }

    const latestApplication = await pool.query(
      `
      SELECT
        application_id
      FROM tbl_one_on_one_applications
      WHERE player_id = $1
      ORDER BY
        application_date DESC,
        application_id DESC
      LIMIT 1
      `,
      [application.player_id]
    );

    if (
      latestApplication.rowCount === 0 ||
      Number(
        latestApplication.rows[0].application_id
      ) !== Number(application_id)
    ) {
      return sendErrorResponse(
        res,
        409,
        "Only the latest application can be renewed."
      );
    }

    const coachResult = await pool.query(
      `
      SELECT
        coach_id,
        full_name
      FROM tbl_coach
      WHERE coach_id = $1
      `,
      [Number(coach_id)]
    );

    if (coachResult.rowCount === 0) {
      return sendErrorResponse(
        res,
        404,
        "Coach not found."
      );
    }

    const selectedCoach = coachResult.rows[0];

    const renewalDate = new Date();

    // const coachSlotConflict = await pool.query(
    //   `
    //   SELECT
    //     oa.application_id,
    //     oa.player_id,
    //     p.full_name AS player_name
    //   FROM tbl_one_on_one_applications oa
    //   INNER JOIN tbl_players p
    //     ON oa.player_id = p.player_id
    //   WHERE oa.coach_id = $1
    //     AND oa.preferred_slot = $2
    //     AND EXTRACT(
    //       MONTH FROM oa.application_date
    //     ) = EXTRACT(
    //       MONTH FROM $3::date
    //     )
    //     AND EXTRACT(
    //       YEAR FROM oa.application_date
    //     ) = EXTRACT(
    //       YEAR FROM $3::date
    //     )
    //   LIMIT 1
    //   `,
    //   [
    //     Number(coach_id),
    //     preferred_slot.trim(),
    //     renewalDate,
    //   ]
    // );

    // if (coachSlotConflict.rowCount > 0) {
    //   return sendErrorResponse(
    //     res,
    //     409,
    //     `Coach ${selectedCoach.full_name} is already booked for this time slot by ${coachSlotConflict.rows[0].player_name}.`
    //   );
    // }

    const existingApplication = await pool.query(
      `
      SELECT
        application_id,
        application_type,
        application_date
      FROM tbl_one_on_one_applications
      WHERE player_id = $1
        AND EXTRACT(
          MONTH FROM application_date
        ) = EXTRACT(
          MONTH FROM $2::date
        )
        AND EXTRACT(
          YEAR FROM application_date
        ) = EXTRACT(
          YEAR FROM $2::date
        )
      LIMIT 1
      `,
      [
        application.player_id,
        renewalDate,
      ]
    );

    if (existingApplication.rowCount > 0) {
      return sendErrorResponse(
        res,
        409,
        `Player already has a ${existingApplication.rows[0].application_type.toLowerCase()} application for this month.`
      );
    }

    const renewal = await pool.query(
      `
      INSERT INTO tbl_one_on_one_applications
      (
        player_id,
        coach_id,
        application_date,
        focus_area,
        payment_type,
        fee_amount,
        preferred_slot,
        application_type,
        monthly_performance_review,
        remarks
      )
      VALUES
      (
        $1,
        $2,
        $3,
        $4,
        $5,
        $6,
        $7,
        'Renewal',
        $8,
        $9
      )
      RETURNING *;
      `,
      [
        application.player_id,
        Number(coach_id),
        renewalDate,
        focus_area.trim(),
        payment_type,
        fee_amount,
        preferred_slot.trim(),
        monthly_performance_review || null,
        remarks || null,
      ]
    );

    const userResult = await pool.query(
      `
      SELECT
        full_name
      FROM tbl_users
      WHERE user_id = $1
      `,
      [req.user.user_id]
    );

    const performedBy =
      userResult.rows[0]?.full_name || "System";

    await pool.query(
      `
      INSERT INTO tbl_notification_logs
      (
        module_name,
        action,
        description,
        performed_by
      )
      VALUES
      ($1, $2, $3, $4)
      `,
      [
        "One-on-One Training",
        "Renewed",
        `${application.player_name} renewed one-on-one training with Coach ${selectedCoach.full_name}.`,
        performedBy,
      ]
    );

    return sendSuccessResponse(
      res,
      201,
      "One-on-one training renewed successfully.",
      renewal.rows[0]
    );
  } catch (error) {
    console.error(
      "Renew One-on-One Error:",
      error
    );

    return sendErrorResponse(
      res,
      500,
      error.message ||
      "Internal Server Error"
    );
  }
};


exports.getAllApplications = async (req, res) => {
  const now = new Date();

  const month = req.query.month !== undefined
    ? Number(req.query.month)
    : now.getMonth() + 1;

  const year = req.query.year !== undefined
    ? Number(req.query.year)
    : now.getFullYear();

  try {
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return sendErrorResponse(res, 400, "Invalid month.");
    }

    if (!Number.isInteger(year) || year < 2000) {
      return sendErrorResponse(res, 400, "Invalid year.");
    }

    const [applications, totalApplications] = await Promise.all([
      pool.query(
        `
        WITH ranked_applications AS (
          SELECT
            oa.*,
            ROW_NUMBER() OVER (
              PARTITION BY oa.player_id
              ORDER BY
                CASE
                  WHEN date_trunc('month', oa.application_date) =
                       make_date($2, $1, 1)
                  THEN 1
                  WHEN date_trunc('month', oa.application_date) =
                       make_date($2, $1, 1) - INTERVAL '1 month'
                  THEN 2
                  WHEN oa.is_active = FALSE
                  THEN 3
                  ELSE 4
                END,
                oa.application_date DESC,
                oa.application_id DESC
            ) AS rn
          FROM tbl_one_on_one_applications oa
          WHERE oa.renewal_status = 'Active'
        )
        SELECT
          ra.application_id,
          p.player_id,
          p.admission_id,
          p.full_name AS student_name,
          ra.coach_id,
          c.full_name AS coach_name,
          ra.focus_area,
          ra.payment_type,
          CASE
            WHEN date_trunc('month', ra.application_date) =
                 make_date($2, $1, 1)
            THEN ra.payment_status
            ELSE 'Pending'
          END AS payment_status,
          ra.fee_amount,
          ra.preferred_slot,
          ra.application_type,
          ra.application_date,
          ra.monthly_performance_review,
          ra.is_payment_confirmed,
          ra.remarks,
          ra.is_active,
          ra.created_at,
          ra.updated_at,
          EXTRACT(MONTH FROM ra.application_date)::INT AS application_month,
          EXTRACT(YEAR FROM ra.application_date)::INT AS application_year
        FROM ranked_applications ra
        JOIN tbl_players p
          ON p.player_id = ra.player_id
        LEFT JOIN tbl_coach c
          ON c.coach_id = ra.coach_id
        WHERE
          p.is_active = TRUE
          AND ra.rn = 1
          AND (
            date_trunc('month', ra.application_date) =
              make_date($2, $1, 1)
            OR date_trunc('month', ra.application_date) =
              make_date($2, $1, 1) - INTERVAL '1 month'
            OR ra.is_active = FALSE
          )
        ORDER BY
          ra.application_date DESC,
          ra.application_id DESC
        `,
        [month, year]
      ),

      pool.query(
        `
        SELECT COUNT(DISTINCT p.player_id)::INT AS total_applications
        FROM tbl_one_on_one_applications oa
        JOIN tbl_players p
          ON p.player_id = oa.player_id
        WHERE
          p.is_active = TRUE
          AND oa.renewal_status = 'Active'
        `
      ),
    ]);

    const data = applications.rows.map((row) => {
      const isCurrentMonth =
        Number(row.application_month) === month &&
        Number(row.application_year) === year;

      const paymentStatus = isCurrentMonth
        ? row.payment_status
        : row.is_active
          ? "Pending"
          : row.payment_status;

      return {
        ...row,
        status: row.is_active ? "Active" : "Inactive",
        sessions: 1,
        payment_status: paymentStatus,
        is_payment_confirmed:
          paymentStatus === "Pending" ? false : row.is_payment_confirmed,
      };
    });

    const statistics = {
      total_applications:
        totalApplications.rows[0].total_applications,

      active_sessions: data.filter(
        (item) => item.is_active === true
      ).length,

      pending_renewal: data.filter(
        (item) => item.payment_status === "Pending"
      ).length,

      this_month: data.filter(
        (item) =>
          Number(item.application_month) === month &&
          Number(item.application_year) === year
      ).length,
    };

    return sendSuccessResponse(
      res,
      200,
      "Applications fetched successfully.",
      {
        month,
        year,
        statistics,
        applications: data,
      }
    );
  } catch (error) {
    console.log("Get all applications error:", error);

    return sendErrorResponse(
      res,
      500,
      error.message || "Internal Server Error"
    );
  }
};

exports.getPlayerApplications = async (req, res) => {
  const { player_id } = req.params;

  if (!player_id) {
    return sendErrorResponse(res, 400, "Player ID is required.");
  }

  if (isNaN(player_id) || Number(player_id) <= 0) {
    return sendErrorResponse(res, 400, "Invalid player ID.");
  }

  try {
    // Get Player Details
    const playerResult = await pool.query(
      `
      SELECT
        p.player_id,
        p.admission_id,
        p.full_name,
        (
          SELECT oa.focus_area
          FROM tbl_one_on_one_applications oa
          WHERE oa.player_id = p.player_id
          ORDER BY oa.application_date DESC, oa.application_id DESC
          LIMIT 1
        ) AS focus_area,
        p.phone_number,
        p.email
      FROM tbl_players p
      WHERE p.player_id = $1
      `,
      [player_id]
    );

    if (playerResult.rowCount === 0) {
      return sendErrorResponse(res, 404, "Player not found.");
    }

    const player = playerResult.rows[0];

    // Get Player Applications
    const applications = await pool.query(
      `
      SELECT
        oa.application_id,
        oa.coach_id,
        c.full_name AS coach_name,
        oa.focus_area,
        oa.payment_type,
        CASE
          WHEN oa.is_active = TRUE THEN 'Active'
          ELSE 'Inactive'
        END AS status,
        2 AS sessions,
        oa.payment_status,
        oa.fee_amount,
        oa.preferred_slot,
        oa.application_type,
        oa.application_date,
        oa.monthly_performance_review,
        oa.remarks,
        oa.created_at,
        oa.updated_at
      FROM tbl_one_on_one_applications oa
      INNER JOIN tbl_coach c
        ON oa.coach_id = c.coach_id
      WHERE oa.player_id = $1
      ORDER BY oa.application_id DESC
      `,
      [player_id]
    );

    return sendSuccessResponse(
      res,
      200,
      "Player one-on-one applications fetched successfully.",
      {
        player,
        applications: applications.rows,
      }
    );
  } catch (error) {
    return sendErrorResponse(
      res,
      500,
      error.message || "Internal Server Error"
    );
  }
};

exports.getApplicationById = async (req, res) => {
  const { application_id } = req.params;

  if (!application_id || isNaN(application_id)) {
    return sendErrorResponse(res, 400, "Invalid application ID.");
  }

  const applicationId = Number(application_id);

  if (applicationId <= 0) {
    return sendErrorResponse(
      res,
      400,
      "Application ID must be a positive number.",
    );
  }

  try {
    const application = await pool.query(
      `
      SELECT
        oa.application_id,

        oa.player_id,
        p.full_name AS player_name,

        oa.coach_id,
        c.full_name AS coach_name,

        oa.focus_area,
        oa.payment_type,
        oa.fee_amount,
        oa.preferred_slot,
        oa.application_date,
        oa.monthly_performance_review,
        oa.remarks,

        oa.created_at,
        oa.updated_at

      FROM tbl_one_on_one_applications oa

      INNER JOIN tbl_players p
      ON oa.player_id = p.player_id

      INNER JOIN tbl_coach c
      ON oa.coach_id = c.coach_id

      WHERE oa.application_id = $1
      `,
      [application_id],
    );

    if (application.rowCount === 0) {
      return sendErrorResponse(res, 404, "Application not found.");
    }

    return sendSuccessResponse(
      res,
      200,
      "Application fetched successfully.",
      application.rows[0],
    );
  } catch (error) {

    return sendErrorResponse(
      res,
      500,
      error.message || "Internal Server Error"
    );

  }
};


exports.updateOneOnOneApplicationStatus = async (req, res) => {
  const { id } = req.params;
  const { is_active } = req.body;

  // Validate application ID
  if (!id) {
    return sendErrorResponse(
      res,
      400,
      "Application ID is required."
    );
  }

  if (
    !Number.isInteger(Number(id)) ||
    Number(id) <= 0
  ) {
    return sendErrorResponse(
      res,
      400,
      "Invalid Application ID."
    );
  }

  // Validate is_active
  if (is_active === undefined) {
    return sendErrorResponse(
      res,
      400,
      "is_active is required."
    );
  }

  if (typeof is_active !== "boolean") {
    return sendErrorResponse(
      res,
      400,
      "is_active must be a boolean value."
    );
  }

  try {
    // ==========================================
    // CHECK APPLICATION AND PLAYER STATUS
    // ==========================================

    const applicationResult = await pool.query(
      `
      SELECT
        o.*,
        p.is_active AS player_is_active

      FROM tbl_one_on_one_applications o

      INNER JOIN tbl_players p
        ON p.player_id = o.player_id

      WHERE o.application_id = $1
      `,
      [id]
    );

    if (applicationResult.rowCount === 0) {
      return sendErrorResponse(
        res,
        404,
        "One-on-one application not found."
      );
    }

    const application = applicationResult.rows[0];

    if (application.player_is_active !== true) {
      return sendErrorResponse(
        res,
        400,
        "Cannot activate or deactivate the application because the player is inactive."
      );
    }

    // ==========================================
    // CHECK CURRENT APPLICATION STATUS
    // ==========================================

    if (application.is_active === is_active) {
      return sendErrorResponse(
        res,
        409,
        `Application is already ${is_active ? "active" : "inactive"
        }.`
      );
    }

    // ==========================================
    // UPDATE APPLICATION STATUS
    // ==========================================

    const updateResult = await pool.query(
      `
      UPDATE tbl_one_on_one_applications

      SET
        is_active = $1,
        updated_at = CURRENT_TIMESTAMP

      WHERE application_id = $2

      RETURNING *;
      `,
      [is_active, id]
    );

    return sendSuccessResponse(
      res,
      200,
      `Application ${is_active ? "activated" : "deactivated"
      } successfully.`,
      updateResult.rows[0]
    );
  } catch (error) {
    console.error(
      "Update One-on-One Application Status Error:",
      error
    );

    return sendErrorResponse(
      res,
      500,
      error.message ||
      "Internal Server Error"
    );
  }
};


exports.updateApplication = async (req, res) => {
  const { application_id } = req.params;

  if (!application_id) {
    return sendErrorResponse(
      res,
      400,
      "Application ID is required"
    );
  }

  if (
    isNaN(application_id) ||
    Number(application_id) <= 0
  ) {
    return sendErrorResponse(
      res,
      400,
      "Invalid application ID"
    );
  }

  try {
    const allowedFields = [
      "coach_id",
      "focus_area",
      "payment_type",
      "fee_amount",
      "preferred_slot",
      "monthly_performance_review",
      "remarks",
    ];

    const updates = [];
    const values = [];

    let index = 1;

    const existingApplication = await pool.query(
      `
      SELECT
        oa.application_id,
        oa.player_id,
        oa.coach_id,
        oa.preferred_slot,
        oa.application_date,
        oa.application_type,
        oa.focus_area,
        oa.payment_type,
        oa.fee_amount,
        oa.monthly_performance_review,
        oa.remarks,
        p.full_name AS player_name,
        p.is_active AS player_is_active,
        c.full_name AS coach_name
      FROM tbl_one_on_one_applications oa
      INNER JOIN tbl_players p
        ON oa.player_id = p.player_id
      INNER JOIN tbl_coach c
        ON oa.coach_id = c.coach_id
      WHERE oa.application_id = $1
      `,
      [application_id]
    );

    if (existingApplication.rowCount === 0) {
      return sendErrorResponse(
        res,
        404,
        "Application not found"
      );
    }

    const currentApplication =
      existingApplication.rows[0];

    if (currentApplication.player_is_active !== true) {
      return sendErrorResponse(
        res,
        400,
        "Inactive player application cannot be updated"
      );
    }

    if (req.body.coach_id !== undefined) {
      if (
        isNaN(req.body.coach_id) ||
        Number(req.body.coach_id) <= 0
      ) {
        return sendErrorResponse(
          res,
          400,
          "Invalid coach ID"
        );
      }

      const coach = await pool.query(
        `
        SELECT
          coach_id,
          full_name
        FROM tbl_coach
        WHERE coach_id = $1
        `,
        [Number(req.body.coach_id)]
      );

      if (coach.rowCount === 0) {
        return sendErrorResponse(
          res,
          404,
          "Coach not found"
        );
      }
    }

    if (req.body.fee_amount !== undefined) {
      if (
        req.body.fee_amount === null ||
        isNaN(req.body.fee_amount) ||
        Number(req.body.fee_amount) <= 0
      ) {
        return sendErrorResponse(
          res,
          400,
          "Fee amount must be greater than zero"
        );
      }
    }

    if (req.body.focus_area !== undefined) {
      if (
        typeof req.body.focus_area !== "string" ||
        !req.body.focus_area.trim()
      ) {
        return sendErrorResponse(
          res,
          400,
          "Focus area cannot be empty"
        );
      }
    }

    if (req.body.preferred_slot !== undefined) {
      if (
        typeof req.body.preferred_slot !== "string" ||
        !req.body.preferred_slot.trim()
      ) {
        return sendErrorResponse(
          res,
          400,
          "Preferred slot cannot be empty"
        );
      }
    }

    const finalCoachId =
      req.body.coach_id !== undefined
        ? Number(req.body.coach_id)
        : Number(currentApplication.coach_id);

    const finalPreferredSlot =
      req.body.preferred_slot !== undefined
        ? req.body.preferred_slot.trim()
        : currentApplication.preferred_slot;

    // const coachSlotConflict = await pool.query(
    //   `
    //   SELECT
    //     oa.application_id,
    //     oa.player_id,
    //     p.full_name AS player_name,
    //     oa.preferred_slot
    //   FROM tbl_one_on_one_applications oa
    //   INNER JOIN tbl_players p
    //     ON oa.player_id = p.player_id
    //   WHERE oa.coach_id = $1
    //     AND oa.preferred_slot = $2
    //     AND oa.application_id <> $3
    //   LIMIT 1
    //   `,
    //   [
    //     finalCoachId,
    //     finalPreferredSlot,
    //     application_id,
    //   ]
    // );

    // if (coachSlotConflict.rowCount > 0) {
    //   return sendErrorResponse(
    //     res,
    //     409,
    //     `Coach is already booked for this time slot by ${coachSlotConflict.rows[0].player_name}.`
    //   );
    // }

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        let value = req.body[field];

        if (field === "coach_id") {
          value = Number(value);
        }

        if (field === "fee_amount") {
          value = Number(value);
        }

        if (
          field === "focus_area" ||
          field === "preferred_slot"
        ) {
          value = value.trim();
        }

        if (
          field === "monthly_performance_review" ||
          field === "remarks"
        ) {
          value =
            value === "" ? null : value;
        }

        updates.push(
          `${field} = $${index}`
        );

        values.push(value);
        index++;
      }
    }

    if (updates.length === 0) {
      return sendErrorResponse(
        res,
        400,
        "No fields provided to update"
      );
    }

    updates.push(
      "updated_at = CURRENT_TIMESTAMP"
    );

    values.push(application_id);

    const result = await pool.query(
      `
      UPDATE tbl_one_on_one_applications
      SET ${updates.join(", ")}
      WHERE application_id = $${index}
      RETURNING *;
      `,
      values
    );

    const updatedApplication =
      result.rows[0];

    const updatedCoachResult =
      await pool.query(
        `
        SELECT
          coach_id,
          full_name
        FROM tbl_coach
        WHERE coach_id = $1
        `,
        [updatedApplication.coach_id]
      );

    const updatedCoach =
      updatedCoachResult.rows[0];

    const userResult = await pool.query(
      `
      SELECT
        full_name
      FROM tbl_users
      WHERE user_id = $1
      `,
      [req.user.user_id]
    );

    const performedBy =
      userResult.rows[0]?.full_name ||
      "System";

    await pool.query(
      `
      INSERT INTO tbl_notification_logs
      (
        module_name,
        action,
        description,
        performed_by
      )
      VALUES
      ($1, $2, $3, $4)
      `,
      [
        "One-on-One Training",
        "Updated",
        `${currentApplication.player_name}'s one-on-one training application was updated. Coach: ${updatedCoach?.full_name || "N/A"}, Slot: ${updatedApplication.preferred_slot}.`,
        performedBy,
      ]
    );

    return sendSuccessResponse(
      res,
      200,
      "One-on-one application updated successfully",
      updatedApplication
    );
  } catch (error) {
    console.error(
      "Update One-on-One Application Error:",
      error
    );

    return sendErrorResponse(
      res,
      500,
      error.message ||
      "Internal Server Error"
    );
  }
};


exports.deleteApplication = async (req, res) => {
  const { application_id } = req.params;

  if (!application_id || isNaN(application_id)) {
    return sendErrorResponse(res, 400, "Invalid application ID.");
  }

  const applicationId = Number(application_id);

  if (applicationId <= 0) {
    return sendErrorResponse(
      res,
      400,
      "Application ID must be a positive number.",
    );
  }

  try {
    const deleted = await pool.query(
      `
      DELETE FROM tbl_one_on_one_applications
      WHERE application_id = $1
      RETURNING application_id
      `,
      [application_id],
    );

    if (deleted.rowCount === 0) {
      return sendErrorResponse(res, 404, "Application not found.");
    }

    return sendSuccessResponse(res, 200, "Application deleted successfully.", {
      application_id: deleted.rows[0].application_id,
    });
  } catch (error) {

    return sendErrorResponse(
      res,
      500,
      error.message || "Internal Server Error"
    );

  }
};
