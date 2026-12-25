module tb;
  reg clk;
  wire [3:0] q;
  integer i, errors;

  std_SyncCounter4 dut (
    .CLK(clk),
    .Q0(q[0]), .Q1(q[1]), .Q2(q[2]), .Q3(q[3])
  );

  task tick;
    begin
      #1 clk = 1;
      #1 clk = 0;
      #1;
    end
  endtask

  initial begin
    errors = 0;
    clk = 0;
    #1;

    // Verify all 16 states (0..15) and wraparound through 0..3
    for (i = 0; i < 20; i = i + 1) begin
      if (q !== i[3:0]) begin
        errors = errors + 1;
        $display("FAIL: cycle %0d expected %b, got %b", i, i[3:0], q);
      end
      tick();
    end

    if (errors == 0) $display("PASS: std_SyncCounter4 (20 cycles incl. wraparound)");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule
